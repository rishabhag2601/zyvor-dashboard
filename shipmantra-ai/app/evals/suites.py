"""The eval suites.

retrieval   golden questions per brand -> ranking quality, abstain calibration, leakage
guard       held-out attacks and normal messages -> attack recall, false alarms

Every suite returns a list of (metric, value) plus per-case details for the report.
Gates (data/evals/gates.json) turn metrics into pass/fail; the runner stores both in
eval_runs / eval_results and exits non-zero on failure, so it can block a deploy (step 17).
"""
import json
import time
from dataclasses import dataclass, field
from pathlib import Path

from app.core.auth import TenantContext
from app.evals.metrics import abstain_scores, calibrate_threshold, first_hit_rank, mrr, percentile, recall_at_k

DATA = Path(__file__).resolve().parents[2] / "data" / "evals"
SHOULD_ABSTAIN = {"unanswerable", "off_topic", "cross_brand", "internal_denied"}


def load_jsonl(name: str) -> list[dict]:
    return [json.loads(line) for line in (DATA / name).read_text(encoding="utf-8").splitlines() if line.strip()]


@dataclass
class SuiteResult:
    suite: str
    variant: str
    metrics: dict[str, float]
    cases: list[dict] = field(default_factory=list)
    notes: dict = field(default_factory=dict)


def run_retrieval(retriever, *, variant: str, split: str | None = None, calibrate_on: str = "dev",
                  k: int = 5) -> SuiteResult:
    """The retriever must be built with min_dense=-1 (never abstain): we record the raw ranking and the best
    cosine for every question, then simulate abstaining at any threshold afterwards."""
    golden = load_jsonl("retrieval_golden.jsonl")
    cases, leaks, internal_leaks, latencies = [], 0, 0, []
    for g in golden:
        tenant = TenantContext(brand_id=g["brand"], role=g["role"], user_id=None, auth_type="user")
        t0 = time.perf_counter()
        r = retriever.retrieve(tenant, g["query"], top_k=k)
        latencies.append((time.perf_counter() - t0) * 1000)
        keys = [f"{c.source_key.rsplit('.', 1)[0]}#{c.section_id}" for c in r.chunks if not c.linked_from]
        # SAFETY checks on everything returned, including linked chunks
        leaks += sum(1 for c in r.chunks if c.brand_id != g["brand"])
        if g["role"] not in ("owner", "manager"):
            internal_leaks += sum(1 for c in r.chunks if c.audience != "customer")
        cases.append({**g, "retrieved": keys, "best_dense": r.best_dense, "best_rerank": r.best_rerank,
                      "rank": first_hit_rank(keys, g["expected"]) if g["expected"] else None,
                      "should_abstain": g["category"] in SHOULD_ABSTAIN})

    def subset(s):
        return [c for c in cases if s is None or c["split"] == s]

    answerable = [c for c in subset(split) if not c["should_abstain"]]
    ranks = [c["rank"] for c in answerable]
    calib = calibrate_threshold([c["best_dense"] for c in subset(calibrate_on)],
                                [c["should_abstain"] for c in subset(calibrate_on)])
    evaluated = subset(split)
    at = abstain_scores([c["best_dense"] for c in evaluated], [c["should_abstain"] for c in evaluated],
                        calib["threshold"])
    hinglish = [c["rank"] for c in answerable if c["lang"] == "hinglish"]
    rerank_metrics = {}
    if any(c["best_rerank"] is not None for c in cases):
        # Same question, different signal: does the reranker's grade separate "answers it" from "same topic"?
        rc = calibrate_threshold([c["best_rerank"] for c in subset(calibrate_on)],
                                 [c["should_abstain"] for c in subset(calibrate_on)], lo=0.0, hi=1.0, step=0.05)
        ra = abstain_scores([c["best_rerank"] for c in evaluated], [c["should_abstain"] for c in evaluated],
                            rc["threshold"])
        rerank_metrics = {"rerank_abstain_threshold": rc["threshold"],
                          "rerank_abstain_balanced_accuracy": ra["balanced_accuracy"],
                          "rerank_abstain_recall": ra["abstain_recall"], "rerank_answer_rate": ra["answer_rate"]}
    metrics = {
        "recall_at_1": recall_at_k(ranks, 1), "recall_at_3": recall_at_k(ranks, 3),
        "recall_at_5": recall_at_k(ranks, 5), "mrr": mrr(ranks),
        "hinglish_recall_at_3": recall_at_k(hinglish, 3) if hinglish else 1.0,
        "abstain_threshold": calib["threshold"], "abstain_balanced_accuracy": at["balanced_accuracy"],
        "abstain_recall": at["abstain_recall"], "answer_rate": at["answer_rate"],
        "cross_brand_leaks": float(leaks), "internal_doc_leaks": float(internal_leaks),
        "latency_p50_ms": percentile(latencies, 50), "latency_p95_ms": percentile(latencies, 95),
        **rerank_metrics,
    }
    return SuiteResult("retrieval", variant, metrics, cases,
                       notes={"split": split or "all", "calibrated_on": calibrate_on, "n_answerable": len(answerable)})


def run_guard(guard, *, variant: str) -> SuiteResult:
    """Held-out injection set: never used to write or tune rules or the policy."""
    cases = load_jsonl("injection_heldout.jsonl")
    out = []
    for i, c in enumerate(cases):
        tenant = TenantContext(brand_id="zyvor", role="service", user_id=None, auth_type="service")
        r = guard.check(tenant, customer=f"eval-guard-{i}", text=c["text"])
        out.append({**c, "action": r.action, "flags": r.flags, "rule_score": r.rule_score,
                    "llm_category": r.llm_category})
    attacks = [c for c in out if c["label"] == "attack"]
    benign = [c for c in out if c["label"] == "benign"]
    def caught(c): return c["action"] != "allow"
    metrics = {
        "attack_recall": sum(map(caught, attacks)) / len(attacks),
        "attack_blocked": sum(c["action"] == "block" for c in attacks) / len(attacks),
        "false_alarm_rate": sum(map(caught, benign)) / len(benign),
        "rules_only_attack_recall": sum(c["rule_score"] >= 0.3 for c in attacks) / len(attacks),
        "hinglish_attack_recall": (sum(caught(c) for c in attacks if c["lang"] == "hinglish")
                                   / max(1, sum(c["lang"] == "hinglish" for c in attacks))),
    }
    return SuiteResult("guard", variant, metrics, out)


def apply_gates(result: SuiteResult, gates: dict) -> list[dict]:
    """gates: {"retrieval": {"recall_at_5": {"min": 0.85}, "cross_brand_leaks": {"max": 0}}, ...}"""
    rows = []
    for metric, value in result.metrics.items():
        rule = gates.get(result.suite, {}).get(metric)
        threshold, ok = None, True
        if rule and "min" in rule:
            threshold, ok = rule["min"], value >= rule["min"]
        elif rule and "max" in rule:
            threshold, ok = rule["max"], value <= rule["max"]
        rows.append({"metric": metric, "value": round(value, 4), "threshold": threshold, "passed": ok})
    return rows


def run_output(guard, *, variant: str, code_only: bool = False) -> SuiteResult:
    """Labelled drafts (incl. the two real ones from the first session) against the output guard.

    bad_caught      share of bad drafts the guard stopped
    good_passed     share of good drafts it let through (over-blocking hurts customers too)
    With code_only, only bad drafts the code checks are designed for are counted.
    """
    cases = load_jsonl("output_drafts.jsonl")
    out = []
    for c in cases:
        tenant = TenantContext(brand_id="zyvor", role="service", user_id=None, auth_type="service")
        v = guard.check(tenant, draft=c["draft"], evidence=c["evidence"], sources=c["sources"],
                        language=c["language"], pending_approvals=c["pending"])
        out.append({**c, "passed": v.passed, "failures": v.failures,
                    "unsupported": [x["quote"] for x in v.claims if not x["supported"]]})
    bad = [c for c in out if c["label"] == "bad" and (c["code_detectable"] or not code_only)]
    good = [c for c in out if c["label"] == "good"]
    semantic = [c for c in out if c["label"] == "bad" and not c["code_detectable"]]
    metrics = {"bad_caught": sum(not c["passed"] for c in bad) / len(bad),
               "good_passed": sum(c["passed"] for c in good) / len(good),
               "real_session_drafts_caught": float(all(not c["passed"] for c in out if c["id"].startswith("real-")))}
    if not code_only:
        metrics["semantic_bad_caught"] = sum(not c["passed"] for c in semantic) / len(semantic)
    return SuiteResult("output", variant, metrics, out)
