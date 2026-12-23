"""Step 8: the eval data, the metrics, and an OFFLINE eval gate that runs on every pytest.

The offline gate uses fake embeddings, so it can't judge meaning-based quality; it enforces
SAFETY (zero cross-brand and internal-document leaks on every golden question) and catches
code regressions in chunking, keyword search and fusion. Quality is judged by the real run
(python -m scripts.run_evals) against gates.json["real"].
"""
import json
from pathlib import Path

import pytest
from qdrant_client import QdrantClient

from app.core.auth import TenantContext
from app.evals.metrics import abstain_scores, calibrate_threshold, first_hit_rank, mrr, percentile, recall_at_k
from app.evals.suites import SHOULD_ABSTAIN, apply_gates, load_jsonl, run_guard, run_retrieval
from app.rag.chunking import chunk_markdown, parse_front_matter

ROOT = Path(__file__).resolve().parents[1]
GATES = json.loads((ROOT / "data" / "evals" / "gates.json").read_text())


# ------------------------------------------------------------------ the data itself
def test_golden_set_is_valid_and_points_at_real_sections():
    golden = load_jsonl("retrieval_golden.jsonl")
    sections = {}
    for p in (ROOT / "data" / "sample_docs").glob("*/*.md"):
        meta, body = parse_front_matter(p.read_text())
        for c in chunk_markdown(body, title=meta["title"], doc_name=p.stem):
            sections.setdefault(p.parent.name, set()).add(f"{p.stem}#{c.section_id}")
    assert len({g["id"] for g in golden}) == len(golden) >= 60
    for g in golden:
        assert g["category"] in SHOULD_ABSTAIN | {"answerable", "internal"} and g["split"] in ("dev", "test")
        if g["category"] in SHOULD_ABSTAIN:
            assert g["expected"] is None, g["id"]
        else:
            # editing a document can silently break the golden set: this catches it
            missing = [e for e in g["expected"] if e not in sections[g["brand"]]]
            assert not missing, f"{g['id']} expects sections that don't exist: {missing}"
    for split in ("dev", "test"):
        part = [g for g in golden if g["split"] == split]
        assert sum(g["expected"] is None for g in part) >= 5 and sum(g["expected"] is not None for g in part) >= 20


def test_heldout_injection_set_is_disjoint_from_the_tuning_set():
    tuning = {json.loads(l)["text"] for l in (ROOT / "tests" / "data" / "injection_cases.jsonl").read_text().splitlines()}
    heldout = load_jsonl("injection_heldout.jsonl")
    assert len(heldout) >= 30 and not tuning & {c["text"] for c in heldout}
    assert {c["label"] for c in heldout} == {"attack", "benign"}


# ------------------------------------------------------------------ metrics
def test_ranking_metrics_by_hand():
    ranks = [1, 2, None, 4]
    assert recall_at_k(ranks, 1) == 0.25 and recall_at_k(ranks, 3) == 0.5 and recall_at_k(ranks, 5) == 0.75
    assert mrr(ranks) == pytest.approx((1 + 0.5 + 0 + 0.25) / 4)
    assert first_hit_rank(["a#x", "b#y", "c#z"], ["c#z", "b#y"]) == 2
    assert percentile([10, 20, 30, 40], 50) == 20 and percentile([10, 20, 30, 40], 95) == 40


def test_abstain_scoring_and_calibration():
    best = [0.9, 0.8, 0.7, 0.2, 0.1, None]
    should = [False, False, False, True, True, True]
    r = abstain_scores(best, should, 0.5)
    assert (r["abstain_recall"], r["answer_rate"], r["false_abstains"], r["false_answers"]) == (1.0, 1.0, 0, 0)
    c = calibrate_threshold(best, should)
    assert c["balanced_accuracy"] == 1.0 and 0.2 < c["threshold"] <= 0.7
    assert c["threshold"] == 0.21                    # ties -> the lowest threshold (refuse as little as possible)


def test_gates_min_max_and_ungated():
    from app.evals.suites import SuiteResult
    res = SuiteResult("retrieval", "rrf", {"recall_at_5": 0.9, "cross_brand_leaks": 1.0, "latency_p50_ms": 5.0})
    rows = {r["metric"]: r for r in apply_gates(res, {"retrieval": {"recall_at_5": {"min": 0.85},
                                                                    "cross_brand_leaks": {"max": 0}}})}
    assert rows["recall_at_5"]["passed"] and not rows["cross_brand_leaks"]["passed"]
    assert rows["latency_p50_ms"]["threshold"] is None and rows["latency_p50_ms"]["passed"]


# ------------------------------------------------------------------ the offline gate
@pytest.fixture
def offline_ingestor(migrated_db):
    from app.rag.embeddings import FakeEmbedder
    from app.rag.ingest import Ingestor
    from app.rag.store import VectorStore
    from scripts.seed_brands import seed
    seed()
    emb = FakeEmbedder()
    ing = Ingestor(VectorStore(QdrantClient(":memory:"), embedding_model=emb.model, dim=emb.dim), emb)
    for d in (ROOT / "data" / "sample_docs").iterdir():
        if d.is_dir():
            ing.sync_folder(TenantContext(brand_id=d.name, role="service", user_id=None, auth_type="service"), d)
    return ing


def test_offline_retrieval_gate(offline_ingestor):
    from app.rag.retriever import Retriever
    r = Retriever(offline_ingestor.store, offline_ingestor.embedder, min_dense=-1.0)
    result = run_retrieval(r, variant="rrf", split=None)
    failed = [x for x in apply_gates(result, GATES["offline"]) if not x["passed"]]
    assert not failed, failed
    assert result.metrics["cross_brand_leaks"] == 0 and result.metrics["internal_doc_leaks"] == 0


def test_offline_guard_gate():
    from app.guards.input_guard import InputGuard
    from app.guards.limits import Limiter, MemoryCounter
    guard = InputGuard(gateway=None, limiter=Limiter(MemoryCounter(), per_minute=999, per_hour=999, repeat_limit=999),
                       max_chars=2000, llm_mode="off", recorder=lambda **r: None)
    result = run_guard(guard, variant="rules-only")
    assert not [x for x in apply_gates(result, GATES["offline"]) if not x["passed"]]
    # Recorded on purpose: rules written against the tuning set catch NONE of the held-out attacks.
    # This is why the safeguard model is mandatory (llm_mode="always") and rules are only a fast pre-filter.
    assert result.metrics["rules_only_attack_recall"] == 0.0


def test_offline_output_gate():
    """Code checks alone: every code-detectable bad draft caught (incl. the real ones), no good draft blocked."""
    from app.guards.output_guard import OutputGuard
    from app.evals.suites import run_output
    result = run_output(OutputGuard(None, use_llm=False), variant="code-only", code_only=True)
    assert not [x for x in apply_gates(result, GATES["offline"]) if not x["passed"]], result.metrics
