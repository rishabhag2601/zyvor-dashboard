# Step 7: RAG retrieval

**Goal:** turn a question into a few relevant, cited chunks from the right brand and audience, or say clearly that the documents don't answer it.

**Done when:** `pytest` shows 156 passed (155 plus the Redis test), and `python -m scripts.retrieval_check` finds the expected section for each on-topic question and shows lower scores for the off-topic ones.

## The flow

```
"earrings return ho sakte hain?"            tenant = zyvor / support  → audiences = [customer]
  │
  ├─ dense   Cohere embed (input_type=search_query) → Qdrant "dense" vectors, top 20, brand + audience filter
  ├─ keyword BM25 terms ["earring", "return", "sakte"] → Qdrant "bm25" sparse vectors (IDF on server), top 20
  │
  ├─ RRF     score(chunk) = Σ 1 / (60 + rank in each list)     ← ranks, because cosine and BM25 aren't comparable
  ├─ rerank  optional cross-encoder (Bedrock Rerank) re-scores the fused top 20
  ├─ abstain best cosine < RAG_MIN_DENSE (or rerank < RAG_MIN_RERANK) → answerable = false, no chunks
  ├─ refs    top 3 chunks' links ("returns#refunds") → fetch that section, one hop, max 2
  └─ context "[1] Zyvor Returns and Refunds > Return window\n\nYou can request …"   (6,000-char budget)
```

## Files

| File | Tool | Job |
|---|---|---|
| `app/rag/sparse.py` | `re`, `hashlib` | Tokenizer (English + Hinglish stopwords, tiny stemmer), BM25 term weights, hashed term ids. |
| `app/rag/store.py` | **qdrant-client** | Collection v`h1`: named `dense` vector + `bm25` sparse vector with `Modifier.IDF`; keyword and section lookups. |
| `app/rag/rerank.py` | **boto3** `bedrock-agent-runtime.rerank` | `BedrockReranker` (Cohere Rerank 3.5 / Amazon Rerank) and `NoReranker`. |
| `app/rag/retriever.py` | | Hybrid search, RRF, rerank, abstain, reference expansion, numbered context, role → audiences. |
| `app/api/search.py` | FastAPI | `POST /v1/search`: what an agent would receive, for your brand and role. |
| `scripts/retrieval_check.py` | | Real retriever on 11 questions (English, Hinglish, internal, off-topic). |
| `tests/test_rag_retrieval.py` | pytest, in-memory Qdrant, botocore Stubber | 16 tests, including the Rerank request checked against AWS's API definition. |

## Key ideas

**1. Why hybrid.** Embeddings understand meaning ("money back" ≈ "refund", Hinglish ≈ English) but blur exact tokens: `COD`, `AWB`, `kada`, `₹49`, an order number. BM25 matches exact words and weighs rare ones higher. Customers write both kinds of questions, so we run both searches.

**2. BM25 split between us and Qdrant.** We compute the term-frequency part per chunk at ingest (more mentions help, but with diminishing returns: "saturation"); Qdrant computes IDF at query time from live statistics, so adding documents never requires recomputing old vectors.

**3. RRF uses ranks, not scores.** A cosine of 0.6 and a BM25 score of 7.3 can't be added. Reciprocal Rank Fusion only asks "how high did each list rank this chunk?" and rewards agreement. k = 60 is the standard constant that stops the #1 spot from dominating. Its weakness: it trusts both lists equally, so a bad list adds noise. That's what the reranker fixes.

**4. Rerankers read question and chunk together.** Embedding search scores two vectors made separately. A reranker (cross-encoder) reads both side by side: more precise, slower, so it only re-scores the top 20. It's optional because availability varies by region; turn it on with `RAG_RERANKER=bedrock` once confirmed (command below).

**5. Abstaining is a feature.** If the best evidence is weak, the retriever returns `answerable: false` and nothing else. The agent then says it will check with the team instead of answering from an unrelated paragraph. The threshold (`RAG_MIN_DENSE=0.30`) is a starting guess; `retrieval_check` shows real scores, and step 8 sets it from a labelled set.

**6. One hop through references.** If a top chunk says "see Refunds", the Refunds section is added as linked context, marked `linked_from`. One hop only, at most 2 extra chunks, same brand and audience.

**7. Context for the LLM.** Chunks are numbered `[1] [2]` so answers can cite sources, ordered best-first (models attend most to the start and end of long contexts, the "lost in the middle" effect), and cut at a character budget so prompts stay small and cheap.

**8. Role decides audience.** Support staff and the customer bot get `customer` documents only; owners and managers also get `admin` SOPs. Decided in code from the verified role, never by the model.

**9. Index layout is versioned.** Adding the keyword vector changed the collection layout, so the collection name now ends in `__h1` and the content hash includes the collection name: the next ingest re-indexes everything automatically into the new collection. `--drop-old` removes step 6's collection.

**10. Tests caught a real step 6 bug.** The reference-hop test showed the Refunds chunk without its section name: the rule that avoids repeating the title ("Returns and Refunds" inside "Zyvor Returns and Refunds") also dropped the sub-heading "Refunds". Fixed (only the top-level heading is skipped), covered by a regression test, and `CHUNKER_VERSION` bumped to 2 so every document is re-chunked.

## Run it

```bash
uv pip install -e ".[dev]"
pytest                                               # 156 passed
python -m scripts.ingest_sample_docs --drop-old      # new hybrid collection, re-chunked (~$0.0005)
python -m scripts.retrieval_check                    # real scores; paste them to calibrate RAG_MIN_DENSE

# is a rerank model available in Mumbai?
aws bedrock list-foundation-models --region ap-south-1 --profile shipmantra \
  --query "modelSummaries[?contains(modelId, 'rerank')].modelId"
# if it lists cohere.rerank-v3-5:0 (or amazon.rerank-v1:0), add to .env:
#   RAG_RERANKER=bedrock
#   RAG_RERANK_MODEL=cohere.rerank-v3-5:0

curl -s localhost:8000/v1/search -H "Authorization: Bearer $(python -m scripts.make_token owner@zyvor.example.com zyvor)" \
  -H "Content-Type: application/json" -d '{"query":"earrings return ho sakte hain?"}'
```

## Interview angle

*"How do you make RAG retrieval reliable?"* Hybrid dense + BM25 search fused with RRF, an optional cross-encoder reranker over a small candidate set, strict tenant and audience filters set from the verified role, one-hop expansion of cross-references, a numbered, budgeted context for citations, and an explicit abstain path when evidence is weak, with the threshold calibrated on a labelled set rather than guessed.

## Results on the Mac (23 Dec 2026), Cohere embeddings in Mumbai, no reranker

| Check | Result |
|---|---|
| Expected section in the top 3 | 9/9 |
| Expected section at #1 | 8/9 |
| Hinglish | "earrings return ho sakte hain?" 0.623 vs English 0.690: works |
| Off-topic questions | both refused (`low_relevance`) |
| Weakest on-topic best cosine | 0.506 (Hinglish, selenite) |
| Latency | query embedding about 100–160 ms (first call 450 ms), Qdrant about 10 ms |
| Rerank models in ap-south-1 | none (`[]`) |

The one miss, "my silver ring turned black, how to clean it": dense ranked `product-care#cleaning` #1 (0.652) but keyword search ranked it #6, so equal-weight RRF put it third. This is RRF's known weakness. Step 8 compares weighted fusion and an LLM reranker on a labelled set instead of tuning on 9 questions.
