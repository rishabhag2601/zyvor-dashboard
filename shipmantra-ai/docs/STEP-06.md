# Step 6: RAG ingestion

**Goal:** each brand's documents become searchable vectors in Qdrant, kept exactly in sync with the documents, and isolated per brand.

**Done when:** `pytest` shows 140 passed (139 plus the Redis test), `python -m scripts.ingest_sample_docs` stores 61 chunks for the three brands, and running it again says `unchanged` for every document.

## The pipeline

```
data/sample_docs/zyvor/returns.md
  │
  1. front matter   title, doc_type (policy|faq|product|sop), audience (customer|admin)     PyYAML safe_load
  2. hash           sha256(embedding model + chunker version + text) → same as last time? STOP (free)
  3. chunk          one chunk per section, tables whole, links → refs, header on top          app/rag/chunking.py
                    "Zyvor Returns and Refunds > Refunds\n\nRefunds are made within 5-7 …"
  4. embed          cohere.embed-multilingual-v3 on Bedrock, 96 chunks per call, input_type=search_document
  5. store          Qdrant collection brand_docs__cohere-embed-multilingual-v3
                    point id = uuid5(brand, source_key, version, chunk index)   (deterministic)
                    payload  = brand_id, audience, doc_type, section_id, refs, text, …
  6. swap           write version N+1, then delete version N
  7. record         documents row: version, chunk_count, content_hash, indexed_at
                    llm_calls row: embedding tokens and cost
```

## Files

| File | Tool | Job |
|---|---|---|
| `data/sample_docs/<brand>/*.md` | | 15 sample documents (shipping, returns, FAQ with Hinglish, care, one internal SOP per brand), marked as samples. |
| `app/rag/chunking.py` | `re`, **PyYAML** | Front matter, sections, tables, sentence splits, links → refs, contextual headers. |
| `app/rag/embeddings.py` | **boto3** `invoke_model` | `BedrockCohereEmbedder` (batches of 96, retries, cost in `llm_calls`) and `FakeEmbedder` (offline). |
| `app/rag/store.py` | **qdrant-client** | One collection; tenant index on `brand_id`; every read requires a brand. |
| `app/rag/ingest.py` | SQLAlchemy | Hash check, chunk, embed, upsert, swap versions, sync a folder (with pruning of deleted files). |
| `app/rag/factory.py` | | Builds the Qdrant client, embedder and ingestor from settings (`RAG_EMBEDDER=bedrock|fake`). |
| `app/api/documents.py` | FastAPI | `GET/POST /v1/documents`, `DELETE /v1/documents/{key}`; owners and managers write, support reads. |
| `scripts/ingest_sample_docs.py`, `scripts/rag_peek.py` | | Load the samples; try a raw vector search. |
| `tests/test_rag_ingest.py` | pytest, in-memory Qdrant, botocore Stubber | 23 tests. |

## Key ideas

**1. What makes a good chunk.** One topic (never across a heading), enough context to stand alone (the header `Brand doc > Section`), structure kept (tables whole, rows never cut), and small enough for the embedding model (Cohere on Bedrock accepts 2,048 characters per text; we cap at 1,500).

**2. Contextual headers.** A chunk that says "within 5-7 business days" could be about refunds, delivery or anything. Prefixing "Zyvor Returns and Refunds > Refunds" makes both the vector and the LLM's reading unambiguous. It's the single cheapest retrieval improvement there is.

**3. Tables.** Splitting a table mid-row destroys it. Small tables stay whole; big ones are split by rows with the header row repeated in every part, so each part still makes sense alone. A test checks that no row is lost or duplicated.

**4. Cross-references as metadata.** "see [Refunds](returns.md#refunds)" becomes the text "Refunds" plus `refs: ["returns#refunds"]`. Step 7 can then fetch the referenced section in one hop. A test checks that every link in every sample document points to a section that exists, so a typo in a document fails the build.

**5. Asymmetric embeddings.** Questions and documents look different ("COD hai kya?" vs a policy paragraph). Cohere's `input_type` (`search_query` vs `search_document`) is trained for exactly this, and it's multilingual, so a Hinglish question can match an English policy.

**6. Never mix embedding models.** Vectors from two models live in different spaces. The collection name contains the model, so a model change means a new collection and a full re-index (old one keeps serving until then). Embedders retry; they never fall back.

**7. One collection, many brands.** Each point carries `brand_id`; the payload index is created with `is_tenant=True`, so Qdrant stores each brand's vectors together and keeps filtered search fast. Every read method requires a brand; there's no "search everything" method to misuse.

**8. Sync, not just load.** The hash means re-running costs nothing for unchanged documents. Changed documents get a new version written before the old one is deleted. Files removed from the folder are deleted from Qdrant and Postgres (`prune`). Deterministic point ids make any retry safe.

**9. Audience.** Internal SOPs (`audience: admin`) are indexed alongside customer policies, but the support bot will only search `audience=customer`. A test proves the escalation playbook never comes back for a customer-facing search.

**10. Test without infrastructure.** `QdrantClient(":memory:")` runs the same API in-process, `FakeEmbedder` gives deterministic vectors where similar words still score higher, and `botocore.stub.Stubber` checks the exact Bedrock request (batching at 96, `input_type`, retry on throttling only).

## Run it

```bash
docker compose up -d postgres qdrant redis
uv pip install -e ".[dev]"
pytest                                            # 140 passed
python -m scripts.ingest_sample_docs              # 61 chunks; cost about $0.0005
python -m scripts.ingest_sample_docs              # again: everything "unchanged"
python -m scripts.rag_peek "can I return earrings?" --brand zyvor
python -m scripts.rag_peek "COD hai kya?" --brand towish --audience customer
open http://localhost:6333/dashboard              # Qdrant's web UI: browse the collection
```

## Interview angle

*"How did you design ingestion for a multi-tenant RAG system?"* Structure-aware chunking (sections, whole tables, contextual headers, cross-references as metadata), a multilingual embedding model with query/document input types, one vector collection with a tenant-indexed brand field and brand-required reads, content hashing that includes the model and chunker version for free re-runs and automatic re-indexing, write-new-then-delete-old swaps, and deterministic point ids so every step is safe to retry.

## Later fix (found in step 7)

The header rule dropped any heading whose words appeared in the title, so "Refunds" vanished from "Zyvor Returns and Refunds > Refunds". Now only the top-level heading is skipped when it repeats the title. `CHUNKER_VERSION` is 2, and a regression test covers it.
