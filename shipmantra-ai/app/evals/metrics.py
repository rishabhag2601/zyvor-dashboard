"""Plain-Python metrics, each small enough to check by hand.

recall@k     share of answerable questions where an expected section is in the top k results
MRR          mean of 1 / (rank of the first expected section), 0 if absent. Rewards ranking it HIGH:
             rank 1 -> 1.0, rank 2 -> 0.5, rank 3 -> 0.33
abstain      should-abstain questions (not in the docs, off-topic, other brand, internal for support)
             vs answerable ones: we want to refuse the first and answer the second
"""
import math


def first_hit_rank(retrieved: list[str], expected: list[str]) -> int | None:
    for i, key in enumerate(retrieved, 1):
        if key in expected:
            return i
    return None


def recall_at_k(ranks: list[int | None], k: int) -> float:
    return sum(1 for r in ranks if r is not None and r <= k) / len(ranks) if ranks else 0.0


def mrr(ranks: list[int | None]) -> float:
    return sum(1 / r for r in ranks if r) / len(ranks) if ranks else 0.0


def abstain_scores(best: list[float | None], should_abstain: list[bool], threshold: float) -> dict:
    """Simulate 'abstain if best cosine < threshold' for every question."""
    tp = fp = tn = fn = 0                  # positive = abstained
    for score, should in zip(best, should_abstain):
        abstained = score is None or score < threshold
        if abstained and should: tp += 1
        elif abstained and not should: fp += 1        # refused something we could answer
        elif not abstained and should: fn += 1        # answered something we should have refused
        else: tn += 1
    abstain_recall = tp / (tp + fn) if tp + fn else 1.0      # of the "should refuse", how many we refused
    answer_rate = tn / (tn + fp) if tn + fp else 1.0         # of the answerable, how many we kept
    return {"threshold": threshold, "abstain_recall": abstain_recall, "answer_rate": answer_rate,
            "balanced_accuracy": (abstain_recall + answer_rate) / 2, "false_abstains": fp, "false_answers": fn}


def calibrate_threshold(best, should_abstain, *, lo=0.10, hi=0.80, step=0.01) -> dict:
    """Pick the threshold with the best balanced accuracy; on ties, the LOWER one (refuse less)."""
    candidates = [round(lo + i * step, 2) for i in range(int((hi - lo) / step) + 1)]
    return max((abstain_scores(best, should_abstain, t) for t in candidates),
               key=lambda r: (r["balanced_accuracy"], -r["threshold"]))


def percentile(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    return s[min(len(s) - 1, max(0, math.ceil(p / 100 * len(s)) - 1))]
