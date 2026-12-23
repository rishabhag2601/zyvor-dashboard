"""Step 6: chunking, embeddings, the Qdrant store and ingestion.

Qdrant runs in memory (QdrantClient(":memory:")) and embeddings come from FakeEmbedder,
so these tests need no Docker and no AWS.
"""
import io
import json
from pathlib import Path

import pytest
from botocore.stub import Stubber
from qdrant_client import QdrantClient
from sqlalchemy import select

from app.core.auth import TenantContext
from app.db.models import Document
from app.db.session import get_sessionmaker
from app.rag.chunking import MAX_CHARS, chunk_markdown, parse_front_matter, slugify
from app.rag.embeddings import BedrockCohereEmbedder, FakeEmbedder
from app.rag.ingest import Ingestor
from app.rag.store import VectorStore, collection_name

SAMPLES = Path(__file__).resolve().parents[1] / "data" / "sample_docs"
ZY = TenantContext(brand_id="zyvor", role="service", user_id=None, auth_type="service")
TW = TenantContext(brand_id="towish", role="service", user_id=None, auth_type="service")


# ------------------------------------------------------------------ chunking
DOC = """---
title: Test Returns
doc_type: policy
audience: customer
---
# Returns

> SAMPLE DOCUMENT. Replace me.

## Return window
Returns within 7 days. See [Refunds](#refunds) and [Shipping charges](shipping.md#shipping-charges).

## Exchanges
| Reason | Allowed |
|---|---|
| Wrong size | Yes |
| Damaged | Yes |

## Refunds
Refunds take 5-7 days.
"""


def test_front_matter_and_sections():
    meta, body = parse_front_matter(DOC)
    assert meta == {"title": "Test Returns", "doc_type": "policy", "audience": "customer"}
    chunks = chunk_markdown(body, title=meta["title"], doc_name="returns")
    assert [c.section_id for c in chunks] == ["return-window", "exchanges", "refunds"]
    assert all("SAMPLE DOCUMENT" not in c.text for c in chunks)


def test_contextual_header_without_repeating_the_title():
    _, body = parse_front_matter(DOC)
    c = chunk_markdown(body, title="Test Returns", doc_name="returns")[2]
    assert c.text.startswith("Test Returns > Refunds\n\n")          # "Returns" (H1) is already in the title


def test_sub_heading_kept_even_when_inside_the_title():
    """Regression (found in step 7): "Refunds" is inside "Zyvor Returns and Refunds" but must stay."""
    body = "# Returns and Refunds\n\n## Refunds\nRefunds take 5-7 days.\n"
    c = chunk_markdown(body, title="Zyvor Returns and Refunds", doc_name="returns")[0]
    assert c.text.startswith("Zyvor Returns and Refunds > Refunds\n\n")


def test_links_become_text_and_refs():
    _, body = parse_front_matter(DOC)
    c = chunk_markdown(body, title="Test Returns", doc_name="returns")[0]
    assert "See Refunds and Shipping charges." in c.body and "](" not in c.body
    assert c.refs == ["returns#refunds", "shipping#shipping-charges"]


def test_tables_stay_whole():
    _, body = parse_front_matter(DOC)
    table = chunk_markdown(body, title="T", doc_name="returns")[1]
    assert table.kind == "table" and table.body.count("\n") == 3      # header, separator, 2 rows


def test_big_table_is_split_by_rows_with_header_repeated():
    rows = "\n".join(f"| pincode {i:04d} | {'x' * 40} |" for i in range(60))
    body = f"## Serviceable pincodes\n| Pincode | Notes |\n|---|---|\n{rows}\n"
    chunks = chunk_markdown(body, title="Pins", doc_name="pins", max_chars=600)
    assert len(chunks) > 1
    for c in chunks:
        assert len(c.text) <= 600
        assert c.body.startswith("| Pincode | Notes |\n|---|---|")    # header in every part
        assert all(line.startswith("|") for line in c.body.splitlines())   # no row cut in half
    assert sum(c.body.count("pincode ") for c in chunks) == 60      # no row lost or duplicated


def test_long_paragraph_split_at_sentences():
    body = "## Long\n" + " ".join(f"Sentence number {i} is here." for i in range(200))
    chunks = chunk_markdown(body, title="L", doc_name="l", max_chars=500)
    assert len(chunks) > 1 and all(len(c.text) <= 500 for c in chunks)
    assert all(c.body.rstrip().endswith(".") for c in chunks)


def test_slugs_match_markdown_anchors():
    assert slugify("Return window") == "return-window"
    assert slugify("Failed delivery (NDR)") == "failed-delivery-ndr"
    assert slugify("COD available hai kya?") == "cod-available-hai-kya"


def test_every_sample_doc_chunks_within_limits_and_refs_resolve():
    for brand_dir in [d for d in SAMPLES.iterdir() if d.is_dir()]:
        sections = {}
        for p in brand_dir.glob("*.md"):
            meta, body = parse_front_matter(p.read_text())
            chunks = chunk_markdown(body, title=meta["title"], doc_name=p.stem)
            assert chunks and all(len(c.text) <= MAX_CHARS for c in chunks), p
            sections[p.stem] = chunks
        known = {f"{doc}#{c.section_id}" for doc, cs in sections.items() for c in cs}
        for doc, chunks in sections.items():
            for c in chunks:
                for ref in c.refs:
                    assert ref in known, f"{brand_dir.name}/{doc}: broken link {ref}"   # catches typos in docs


# ------------------------------------------------------------------ embedders
def test_fake_embedder_is_deterministic_normalised_and_meaningful():
    e = FakeEmbedder()
    a = e.embed_query("refund for damaged ring", brand_id="x")
    assert a == e.embed_query("refund for damaged ring", brand_id="x")
    assert abs(sum(v * v for v in a) - 1.0) < 1e-9
    dot = lambda u, v: sum(x * y for x, y in zip(u, v))
    close = e.embed_query("damaged ring refund please", brand_id="x")
    far = e.embed_query("teak board oil once a month", brand_id="x")
    assert dot(a, close) > dot(a, far)


def _cohere_with_stub():
    import boto3
    client = boto3.client("bedrock-runtime", region_name="ap-south-1",
                          aws_access_key_id="testing", aws_secret_access_key="testing")
    provider = type("P", (), {"client": client})()
    rows = []
    return BedrockCohereEmbedder(provider, recorder=lambda **r: rows.append(r), sleep=lambda s: None), \
        Stubber(client), rows


def _body(n, dim=1024):
    payload = json.dumps({"embeddings": [[0.1] * dim for _ in range(n)], "id": "x", "response_type": "embeddings_floats"})
    return {"body": io.BytesIO(payload.encode()), "contentType": "application/json"}


def test_cohere_batches_96_and_sets_input_type():
    emb, stub, rows = _cohere_with_stub()
    texts = [f"chunk {i}" for i in range(100)]
    for batch in (texts[:96], texts[96:]):
        stub.add_response("invoke_model", _body(len(batch)), expected_params={
            "modelId": "cohere.embed-multilingual-v3", "contentType": "application/json", "accept": "application/json",
            "body": json.dumps({"texts": batch, "input_type": "search_document", "truncate": "END"})})
    stub.add_response("invoke_model", _body(1), expected_params={
        "modelId": "cohere.embed-multilingual-v3", "contentType": "application/json", "accept": "application/json",
        "body": json.dumps({"texts": ["where is my order"], "input_type": "search_query", "truncate": "END"})})
    with stub:
        vecs = emb.embed_documents(texts, brand_id="zyvor")
        q = emb.embed_query("where is my order", brand_id="zyvor")
    assert len(vecs) == 100 and len(q) == 1024
    assert [r["step"] for r in rows] == ["embed:search_document"] * 2 + ["embed:search_query"]
    assert rows[0]["brand_id"] == "zyvor" and rows[0]["cost_usd"] > 0


def test_cohere_retries_throttling_but_not_validation():
    emb, stub, rows = _cohere_with_stub()
    stub.add_client_error("invoke_model", service_error_code="ThrottlingException")
    stub.add_response("invoke_model", _body(1))
    with stub:
        assert len(emb.embed_query("hi", brand_id="zyvor")) == 1024
    assert [r["status"] for r in rows] == ["error", "ok"]
    emb2, stub2, _ = _cohere_with_stub()
    stub2.add_client_error("invoke_model", service_error_code="ValidationException")
    from app.llm.types import ProviderError
    with stub2, pytest.raises(ProviderError):
        emb2.embed_query("hi", brand_id="zyvor")


# ------------------------------------------------------------------ store + ingestion
class CountingEmbedder(FakeEmbedder):
    def __init__(self):
        self.calls = 0

    def embed_documents(self, texts, *, brand_id):
        self.calls += 1
        return super().embed_documents(texts, brand_id=brand_id)


@pytest.fixture
def ingestor(migrated_db):
    from scripts.seed_brands import seed
    seed()
    emb = CountingEmbedder()
    return Ingestor(VectorStore(QdrantClient(":memory:"), embedding_model=emb.model, dim=emb.dim), emb)


def test_collection_name_contains_the_embedding_model():
    assert collection_name("cohere.embed-multilingual-v3") == "brand_docs__cohere-embed-multilingual-v3__h1"


def test_ingest_creates_vectors_and_document_row(ingestor):
    r = ingestor.ingest_text(ZY, source_key="returns.md", raw=DOC)
    assert (r.status, r.version, r.chunks) == ("created", 1, 3)
    assert ingestor.store.count("zyvor", source_key="returns.md") == 3
    with get_sessionmaker()() as s:
        d = s.scalar(select(Document))
        assert (d.brand_id, d.title, d.doc_type, d.chunk_count) == ("zyvor", "Test Returns", "policy", 3)
        assert d.content_hash and d.indexed_at


def test_unchanged_document_costs_nothing(ingestor):
    ingestor.ingest_text(ZY, source_key="returns.md", raw=DOC)
    r = ingestor.ingest_text(ZY, source_key="returns.md", raw=DOC)
    assert r.status == "unchanged" and ingestor.embedder.calls == 1       # no second embedding call


def test_changed_document_replaces_old_vectors(ingestor):
    ingestor.ingest_text(ZY, source_key="returns.md", raw=DOC)
    r = ingestor.ingest_text(ZY, source_key="returns.md", raw=DOC.replace("## Refunds\nRefunds take 5-7 days.\n", ""))
    assert (r.status, r.version, r.chunks) == ("updated", 2, 2)
    assert ingestor.store.count("zyvor", source_key="returns.md") == 2     # version 1's vectors are gone
    texts = [p.payload["text"] for p in ingestor.store.search("zyvor", FakeEmbedder().embed_query("refunds", brand_id="z"), limit=10)]
    assert not any("5-7 days" in t for t in texts)


def test_brands_are_isolated_in_one_collection(ingestor):
    ingestor.ingest_text(ZY, source_key="shipping.md", raw=(SAMPLES / "zyvor" / "shipping.md").read_text())
    ingestor.ingest_text(TW, source_key="shipping.md", raw=(SAMPLES / "towish" / "shipping.md").read_text())
    q = FakeEmbedder().embed_query("COD fee shipping charges", brand_id="x")
    zy_hits = ingestor.store.search("zyvor", q, limit=20)
    assert zy_hits and {h.payload["brand_id"] for h in zy_hits} == {"zyvor"}
    assert all("ToWish" not in h.payload["text"] for h in zy_hits)
    with get_sessionmaker()() as s:                                          # same source_key, two rows
        assert len(s.scalars(select(Document).where(Document.source_key == "shipping.md")).all()) == 2


def test_audience_filter_hides_internal_docs_from_customer_search(ingestor):
    ingestor.sync_folder(ZY, SAMPLES / "zyvor")
    q = FakeEmbedder().embed_query("goodwill credit refund above 3000 escalate founder", brand_id="x")
    everything = ingestor.store.search("zyvor", q, limit=50)
    customer_only = ingestor.store.search("zyvor", q, limit=50, audience="customer")
    assert any(h.payload["audience"] == "admin" for h in everything)
    assert customer_only and all(h.payload["audience"] == "customer" for h in customer_only)


def test_sync_folder_is_idempotent_and_prunes_deleted_files(ingestor, tmp_path):
    for name in ("shipping.md", "returns.md", "faq.md"):
        (tmp_path / name).write_text((SAMPLES / "zyvor" / name).read_text())
    first = ingestor.sync_folder(ZY, tmp_path)
    assert {r.status for r in first} == {"created"}
    assert {r.status for r in ingestor.sync_folder(ZY, tmp_path)} == {"unchanged"}
    (tmp_path / "faq.md").unlink()
    third = {r.source_key: r.status for r in ingestor.sync_folder(ZY, tmp_path)}
    assert third["faq.md"] == "deleted" and ingestor.store.count("zyvor", source_key="faq.md") == 0


def test_invalid_metadata_is_rejected(ingestor):
    with pytest.raises(ValueError):
        ingestor.ingest_text(ZY, source_key="x.md", raw="# X\ntext", doc_type="secret")
    with pytest.raises(ValueError):
        ingestor.ingest_text(ZY, source_key="x.md", raw="# X\ntext", audience="everyone")


def test_payload_must_match_brand():
    store = VectorStore(QdrantClient(":memory:"), embedding_model="fake", dim=4)
    store.ensure_collection()
    with pytest.raises(AssertionError):
        store.upsert("zyvor", [("00000000-0000-0000-0000-000000000001", [1, 0, 0, 0], ([1], [1.0]), {"brand_id": "towish"})])


# ------------------------------------------------------------------ API
def test_documents_api_permissions_and_scoping(ingestor):
    from fastapi.testclient import TestClient
    from app.core.auth import create_access_token
    from app.db.models import Role, User, UserBrand
    from app.main import create_app
    from app.rag.factory import get_ingestor
    app = create_app()
    app.dependency_overrides[get_ingestor] = lambda: ingestor
    c = TestClient(app)
    with get_sessionmaker().begin() as s:
        ids = {}
        for role in ("owner", "support"):
            u = User(email=f"{role}@t.example.com"); s.add(u); s.flush()
            s.add(UserBrand(user_id=u.id, brand_id="zyvor", role=Role(role))); ids[role] = u.id
    owner = {"Authorization": f"Bearer {create_access_token(ids['owner'], 'zyvor')}"}
    support = {"Authorization": f"Bearer {create_access_token(ids['support'], 'zyvor')}"}
    doc = {"source_key": "returns.md", "content": DOC}
    assert c.post("/v1/documents", json=doc, headers=support).status_code == 403
    assert c.post("/v1/documents", json=doc, headers=owner).json()["status"] == "created"
    ingestor.ingest_text(TW, source_key="other.md", raw="# Other\ntowish only")
    listed = c.get("/v1/documents", headers=support).json()
    assert [d["source_key"] for d in listed] == ["returns.md"]            # towish's document not listed
    assert c.post("/v1/documents", json={**doc, "source_key": "../etc/passwd"}, headers=owner).status_code == 422
    assert c.delete("/v1/documents/returns.md", headers=owner).json()["status"] == "deleted"
    assert c.delete("/v1/documents/returns.md", headers=owner).status_code == 404
