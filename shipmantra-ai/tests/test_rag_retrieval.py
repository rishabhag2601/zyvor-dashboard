"""Step 7: hybrid retrieval, fusion, reranking, abstaining, references and context.

In-memory Qdrant + FakeEmbedder (word-hash vectors), so no Docker or AWS is needed.
"""
from pathlib import Path

import pytest
from botocore.stub import Stubber
from qdrant_client import QdrantClient

from app.core.auth import TenantContext
from app.rag.embeddings import FakeEmbedder
from app.rag.ingest import Ingestor
from app.rag.rerank import BedrockReranker
from app.rag.retriever import Retriever, allowed_audiences, rrf
from app.rag.sparse import doc_sparse, query_sparse, tokenize
from app.rag.store import VectorStore

SAMPLES = Path(__file__).resolve().parents[1] / "data" / "sample_docs"


def T(brand, role="service"):
    return TenantContext(brand_id=brand, role=role, user_id=None, auth_type="service")


# ------------------------------------------------------------------ keyword vectors
def test_tokenize_drops_stopwords_and_stems_plurals():
    assert tokenize("Mera order kab aayega? Returns hain kya, ₹49 COD") == ["order", "aayega", "return", "₹49", "cod"]


def test_bm25_term_frequency_saturates():
    one = dict(zip(*doc_sparse("refund policy")))
    many = dict(zip(*doc_sparse("refund refund refund refund refund policy")))
    idx = query_sparse("refund")[0][0]
    assert many[idx] > one[idx]                       # more mentions score higher...
    assert many[idx] < 5 * one[idx]                   # ...but far less than 5x (saturation)


def test_rrf_rewards_agreement_between_lists():
    scores = rrf([["a", "b", "c"], ["b", "d"]])
    assert max(scores, key=scores.get) == "b"         # 2nd + 1st beats 1st + absent
    assert scores["b"] == pytest.approx(1 / 62 + 1 / 61)


# ------------------------------------------------------------------ fixtures
@pytest.fixture
def setup(migrated_db):
    from scripts.seed_brands import seed
    seed()
    emb = FakeEmbedder()
    store = VectorStore(QdrantClient(":memory:"), embedding_model=emb.model, dim=emb.dim)
    ing = Ingestor(store, emb)
    for brand in ("zyvor", "towish"):
        ing.sync_folder(T(brand), SAMPLES / brand)
    return store, emb


def make(setup, **kw):
    store, emb = setup
    return Retriever(store, kw.pop("embedder", emb), kw.pop("reranker", None), **{"min_dense": 0.05, **kw})


# ------------------------------------------------------------------ retrieval behaviour
def test_finds_the_right_section(setup):
    r = make(setup).retrieve(T("zyvor"), "can earrings and ear cuffs be returned?")
    assert r.answerable and r.chunks[0].source_key == "returns.md" and r.chunks[0].section_id == "return-window"
    assert r.context.startswith("[1] Zyvor Returns and Refunds > Return window")


def test_keyword_search_rescues_when_dense_is_useless(setup):
    class Blind(FakeEmbedder):                         # every text gets the same vector: dense can't rank
        def embed_query(self, text, *, brand_id):
            return [1.0] + [0.0] * (self.dim - 1)
    r = make(setup, embedder=Blind(), min_dense=-1).retrieve(T("towish"), "never put the board in a dishwasher or soak it")
    board = [c for c in r.chunks if (c.source_key, c.section_id) == ("care.md", "board-care")]
    # keyword search ranks it first and it reaches the results. It isn't necessarily #1 overall:
    # RRF trusts both lists equally, so a useless dense list adds noise. That's why the reranker exists.
    assert board and board[0].sparse_rank == 1


def test_results_never_cross_brands(setup):
    r = make(setup).retrieve(T("towish"), "925 sterling silver ring size ear cuffs")
    assert r.chunks and all("ToWish" in c.text for c in r.chunks)


def test_support_never_sees_internal_docs_owner_does(setup):
    q = "goodwill store credit delay escalate founder refund above 3000"
    assert allowed_audiences(T("zyvor", "support")) == ["customer"]
    assert allowed_audiences(T("zyvor", "owner")) == ["customer", "admin"]
    support = make(setup).retrieve(T("zyvor", "support"), q)
    owner = make(setup).retrieve(T("zyvor", "owner"), q)
    assert all(c.audience == "customer" for c in support.chunks)
    assert owner.chunks[0].source_key == "escalation-playbook.md"


def test_abstains_when_evidence_is_weak(setup):
    r = make(setup, min_dense=0.99).retrieve(T("zyvor"), "what is the capital of France?")
    assert not r.answerable and r.reason == "low_relevance" and r.chunks == [] and r.context == ""


def test_no_results_for_a_brand_without_documents(setup):
    r = make(setup).retrieve(T("shukham"), "return policy")
    assert not r.answerable and r.reason == "no_results"


def test_follows_one_reference_hop(setup):
    q = "shipping charges free on prepaid orders above 499 flat 49 COD handling fee not refundable"
    r = make(setup, top_k=1).retrieve(T("zyvor"), q)
    assert (r.chunks[0].source_key, r.chunks[0].section_id) == ("shipping.md", "shipping-charges")
    linked = [c for c in r.chunks if c.linked_from]
    assert [(c.source_key, c.section_id, c.linked_from) for c in linked] == [("returns.md", "refunds", 1)]
    assert "[2] Zyvor Returns and Refunds > Refunds" in r.context


def test_context_budget_and_numbering(setup):
    r = make(setup, top_k=5, context_chars=450).retrieve(T("zyvor"), "return refund exchange policy")
    assert 1 <= len(r.chunks) < 5
    assert [c.cite for c in r.chunks] == list(range(1, len(r.chunks) + 1))
    assert len(r.context) <= 450 + 400                 # first chunk always kept, even if alone it's long
    assert r.timings_ms.keys() >= {"embed", "search", "rerank"}


# ------------------------------------------------------------------ reranking
class ReverseReranker:
    name = "fake"

    def __init__(self, top_score=0.9):
        self.top_score, self.calls = top_score, 0

    def rerank(self, query, texts, *, top_n, brand_id):
        self.calls += 1
        n = len(texts)
        return [(i, self.top_score * (i + 1) / n) for i in reversed(range(n))][:top_n]   # last becomes first


def test_reranker_decides_the_final_order(setup):
    base = make(setup).retrieve(T("zyvor"), "refund return policy")
    rr = ReverseReranker()
    r = make(setup, reranker=rr).retrieve(T("zyvor"), "refund return policy")
    assert rr.calls == 1 and r.chunks[0].point_id != base.chunks[0].point_id
    assert r.chunks[0].rerank_score == pytest.approx(0.9)


def test_low_rerank_score_abstains(setup):
    r = make(setup, reranker=ReverseReranker(top_score=0.05), min_rerank=0.1).retrieve(T("zyvor"), "refund policy")
    assert not r.answerable and r.reason == "low_relevance"


def test_bedrock_rerank_request_matches_the_aws_api():
    """Stubber validates our request against botocore's own model of the Rerank API."""
    import boto3
    client = boto3.client("bedrock-agent-runtime", region_name="ap-south-1",
                          aws_access_key_id="testing", aws_secret_access_key="testing")
    rows = []
    rr = BedrockReranker(model_id="cohere.rerank-v3-5:0", region="ap-south-1", session_factory=None,
                         recorder=lambda **r: rows.append(r))
    rr._client = client
    stub = Stubber(client)
    stub.add_response("rerank", {"results": [{"index": 1, "relevanceScore": 0.92}, {"index": 0, "relevanceScore": 0.11}]},
                      expected_params={
        "queries": [{"type": "TEXT", "textQuery": {"text": "COD fee?"}}],
        "sources": [{"type": "INLINE", "inlineDocumentSource": {"type": "TEXT", "textDocument": {"text": t}}}
                    for t in ("care", "COD fee is 49")],
        "rerankingConfiguration": {"type": "BEDROCK_RERANKING_MODEL", "bedrockRerankingConfiguration": {
            "numberOfResults": 2,
            "modelConfiguration": {"modelArn": "arn:aws:bedrock:ap-south-1::foundation-model/cohere.rerank-v3-5:0"}}}})
    with stub:
        assert rr.rerank("COD fee?", ["care", "COD fee is 49"], top_n=5, brand_id="zyvor") == [(1, 0.92), (0, 0.11)]
    assert rows[0]["step"] == "rerank" and rows[0]["status"] == "ok"


# ------------------------------------------------------------------ API
def test_search_api_respects_roles(setup):
    from fastapi.testclient import TestClient
    from app.core.auth import create_access_token
    from app.db.models import Role, User, UserBrand
    from app.db.session import get_sessionmaker
    from app.main import create_app
    from app.rag.factory import get_retriever
    app = create_app()
    app.dependency_overrides[get_retriever] = lambda: make(setup)
    c = TestClient(app)
    ids = {}
    with get_sessionmaker().begin() as s:
        for role in ("owner", "support"):
            u = User(email=f"{role}@r.example.com"); s.add(u); s.flush()
            s.add(UserBrand(user_id=u.id, brand_id="zyvor", role=Role(role))); ids[role] = u.id
    q = {"query": "goodwill store credit escalate founder"}
    assert c.post("/v1/search", json=q).status_code == 401
    for role, expect_admin in (("support", False), ("owner", True)):
        h = {"Authorization": f"Bearer {create_access_token(ids[role], 'zyvor')}"}
        body = c.post("/v1/search", json=q, headers=h).json()
        assert body["answerable"] and any(ch["audience"] == "admin" for ch in body["chunks"]) is expect_admin
        assert all("text" not in ch and "preview" in ch for ch in body["chunks"])
