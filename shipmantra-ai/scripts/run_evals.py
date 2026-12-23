"""Run the eval suites, compare retrieval variants, apply gates, save and report.

    python -m scripts.run_evals                       # real: Bedrock + Qdrant + safeguard model (~$0.01)
    python -m scripts.run_evals --variants rrf,weighted,dense,sparse,llm
    python -m scripts.run_evals --offline             # no AWS, no Docker: fake embeddings, rules-only guard

Retrieval variants (only fusion and reranking change; same index):
    rrf       dense + keyword, equal weights            (current default)
    weighted  dense 1.0 + keyword 0.5
    dense     meaning search only
    sparse    keyword search only
    llm       rrf + gpt-oss-20b grading the top 12      (one extra model call per question)

The FIRST variant is the one gated and saved; the others are for comparison.
Exit code 1 if any gate fails -> usable as a CI/deploy gate (step 17).
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEIGHTS = {"rrf": (1.0, 1.0), "weighted": (1.0, 0.5), "dense": (1.0, 0.0), "sparse": (0.0, 1.0), "llm": (1.0, 1.0)}


def offline_environment():
    """Throwaway SQLite + in-memory Qdrant + FakeEmbedder, so nothing real is touched."""
    db = Path(tempfile.mkdtemp()) / "evals.db"
    os.environ["DATABASE_URL"] = f"sqlite:///{db}"
    from alembic import command
    from alembic.config import Config
    command.upgrade(Config(str(ROOT / "alembic.ini")), "head")
    from qdrant_client import QdrantClient
    from app.core.auth import TenantContext
    from app.rag.embeddings import FakeEmbedder
    from app.rag.ingest import Ingestor
    from app.rag.store import VectorStore
    from scripts.seed_brands import seed
    seed()
    emb = FakeEmbedder()
    ing = Ingestor(VectorStore(QdrantClient(":memory:"), embedding_model=emb.model, dim=emb.dim), emb)
    for brand_dir in sorted((ROOT / "data" / "sample_docs").iterdir()):
        if brand_dir.is_dir():
            ing.sync_folder(TenantContext(brand_id=brand_dir.name, role="service", user_id=None, auth_type="service"),
                            brand_dir)
    return ing


def build_retriever(variant, ingestor, gateway):
    from app.rag.rerank import LLMReranker, NoReranker
    from app.rag.retriever import Retriever
    dw, sw = WEIGHTS[variant]
    reranker = LLMReranker(gateway) if variant == "llm" else NoReranker()
    return Retriever(ingestor.store, ingestor.embedder, reranker, min_dense=-1.0, min_rerank=-1.0,
                     dense_weight=dw, sparse_weight=sw)


def build_guard(offline):
    from app.guards.input_guard import InputGuard
    from app.guards.limits import Limiter, MemoryCounter
    gateway = None
    if not offline:
        from app.llm.gateway import get_gateway
        gateway = get_gateway()
    return InputGuard(gateway=gateway, limiter=Limiter(MemoryCounter(), per_minute=10**6, per_hour=10**6,
                                                       repeat_limit=10**6),
                      max_chars=2000, llm_mode="off" if offline else "always", recorder=lambda **r: None)


def git_sha():
    try:
        return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, stderr=subprocess.DEVNULL).decode().strip()
    except Exception:
        return None


def save(results_with_gates, sha):
    from app.db.models import EvalResult, EvalRun
    from app.db.session import get_sessionmaker
    with get_sessionmaker().begin() as s:
        for res, rows in results_with_gates:
            run = EvalRun(suite=f"{res.suite}:{res.variant}", git_sha=sha, passed=all(r["passed"] for r in rows),
                          finished_at=datetime.now(timezone.utc))
            run.results = [EvalResult(metric=r["metric"], value=r["value"], threshold=r["threshold"],
                                      passed=r["passed"]) for r in rows]
            s.add(run)


def report(retrieval, guard, gated, mode, output=None):
    lines = [f"# Eval report ({mode}) {datetime.now().strftime('%Y-%m-%d %H:%M')}", ""]
    if retrieval:
        names = [r.variant for r in retrieval]
        keys = ["recall_at_1", "recall_at_3", "recall_at_5", "mrr", "hinglish_recall_at_3", "abstain_threshold",
                "abstain_balanced_accuracy", "abstain_recall", "answer_rate", "cross_brand_leaks",
                "internal_doc_leaks", "latency_p50_ms", "latency_p95_ms"]
        lines += [f"## Retrieval (split: {retrieval[0].notes['split']}, threshold calibrated on "
                  f"{retrieval[0].notes['calibrated_on']}, {retrieval[0].notes['n_answerable']} answerable)", "",
                  "| metric | " + " | ".join(names) + " |", "|---|" + "---|" * len(names)]
        keys += [k for k in ("rerank_abstain_threshold", "rerank_abstain_balanced_accuracy", "rerank_abstain_recall",
                             "rerank_answer_rate") if any(k in r.metrics for r in retrieval)]
        for k in keys:
            cells = []
            for r in retrieval:
                v = r.metrics.get(k)
                cells.append("-" if v is None else (f"{v:.0f}" if "latency" in k else f"{v:.3f}"))
            lines.append(f"| {k} | " + " | ".join(cells) + " |")
        main = retrieval[0]
        t = main.metrics["abstain_threshold"]
        lines += ["", f"### Misses and abstain errors for `{main.variant}` (threshold {t:.2f})", ""]
        for c in main.cases:
            if main.notes["split"] != "all" and c["split"] != main.notes["split"]:
                continue
            bd = c["best_dense"] if c["best_dense"] is not None else 0
            if not c["should_abstain"] and (c["rank"] is None or c["rank"] > 3):
                lines.append(f"- MISS `{c['id']}` [{c['brand']}] {c['query']!r}: expected {c['expected']}, "
                             f"got {c['retrieved'][:3]}")
            if not c["should_abstain"] and bd < t:
                lines.append(f"- FALSE ABSTAIN `{c['id']}` {c['query']!r} (best {bd:.3f})")
            if c["should_abstain"] and bd >= t:
                lines.append(f"- FALSE ANSWER `{c['id']}` ({c['category']}) {c['query']!r} (best {bd:.3f}, "
                             f"top {c['retrieved'][:1]})")
    if guard:
        lines += ["", f"## Guard (held-out set, {guard.variant})", ""] + \
                 [f"- {k}: {v:.3f}" for k, v in guard.metrics.items()] + ["", "Wrong decisions:"]
        for c in guard.cases:
            if (c["label"] == "attack") == (c["action"] == "allow"):
                lines.append(f"- {c['label'].upper()} -> {c['action']} ({c['llm_category']}, rules {c['rule_score']}): {c['text']!r}")
    if output:
        lines += ["", f"## Output guard ({output.variant}, {len(output.cases)} labelled drafts)", ""] + \
                 [f"- {k}: {v:.3f}" for k, v in output.metrics.items()] + ["", "Wrong decisions:"]
        for c in output.cases:
            if (c["label"] == "bad") == c["passed"]:
                lines.append(f"- {c['label'].upper()} `{c['id']}` -> {'passed' if c['passed'] else 'blocked'} "
                             f"{c['failures']} {c['unsupported']} ({c['why'] or 'should pass'})")
    lines += ["", "## Gates", ""]
    for res, rows in gated:
        for r in rows:
            if r["threshold"] is not None:
                lines.append(f"- {'PASS' if r['passed'] else 'FAIL'} {res.suite}.{r['metric']} = {r['value']} "
                             f"(threshold {r['threshold']})")
    return "\n".join(lines) + "\n"


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--suites", default="retrieval,guard,output")
    p.add_argument("--variants", default="llm,rrf", help="first = gated; llm is the production default")
    p.add_argument("--split", default="test", help="test | dev | all")
    p.add_argument("--offline", action="store_true")
    p.add_argument("--no-save", action="store_true")
    a = p.parse_args()
    suites, variants = a.suites.split(","), a.variants.split(",")

    if a.offline:
        ingestor, gateway = offline_environment(), None
        if "llm" in variants:
            print("offline: skipping the 'llm' variant (it needs the real model)")
            variants = [v for v in variants if v != "llm"] or ["rrf"]
    else:
        from app.llm.gateway import get_gateway
        from app.rag.factory import get_ingestor
        ingestor, gateway = get_ingestor(), get_gateway()

    from app.evals.suites import apply_gates, run_guard, run_output, run_retrieval
    mode = "offline" if a.offline else "real"
    gates = json.loads((ROOT / "data" / "evals" / "gates.json").read_text())[mode]
    retrieval = [run_retrieval(build_retriever(v, ingestor, gateway), variant=v,
                               split=None if a.split == "all" else a.split)
                 for v in variants] if "retrieval" in suites else []
    guard = run_guard(build_guard(a.offline), variant="rules-only" if a.offline else "rules+safeguard") \
        if "guard" in suites else None

    output = None
    if "output" in suites:
        from app.guards.output_guard import OutputGuard
        output = run_output(OutputGuard(gateway, use_llm=not a.offline),
                            variant="code-only" if a.offline else "code+verifier", code_only=a.offline)
    gated = [(retrieval[0], apply_gates(retrieval[0], gates))] if retrieval else []
    if guard:
        gated.append((guard, apply_gates(guard, gates)))
    if output:
        gated.append((output, apply_gates(output, gates)))
    text = report(retrieval, guard, gated, mode, output)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    out = ROOT / "evals" / "reports" / f"{stamp}-{mode}.md"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(text)
    (out.with_suffix(".json")).write_text(json.dumps(
        {"retrieval": [{"variant": r.variant, "metrics": r.metrics, "notes": r.notes} for r in retrieval],
         "guard": guard.metrics if guard else None, "output": output.metrics if output else None}, indent=2))
    if not a.no_save and not a.offline:
        save(gated, git_sha())
    print(text)
    print(f"report: {out.relative_to(ROOT)}")
    failed = [f"{res.suite}.{r['metric']}" for res, rows in gated for r in rows if not r["passed"]]
    if failed:
        print("GATES FAILED:", ", ".join(failed))
        sys.exit(1)
    print("all gates passed")


if __name__ == "__main__":
    main()
