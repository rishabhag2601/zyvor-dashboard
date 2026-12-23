# Step 8: Evals v1

**Goal:** replace "it looked right on a few questions" with numbers, measured on data that wasn't used for tuning, and gates that fail the build when quality or safety slips.

**Done when:** `pytest` shows 163 passed (162 plus the Redis test), including the offline eval gate, and `python -m scripts.run_evals` produces a report comparing retrieval variants and the guard on held-out attacks.

## What is measured

| Suite | Data | Metrics |
|---|---|---|
| **retrieval** | `data/evals/retrieval_golden.jsonl`: 64 questions over 3 brands (44 answerable, 5 internal, 6 in-domain-but-not-covered, 3 off-topic, 4 other brand's products, 2 internal asked by support), 11 in Hinglish, fixed **dev/test split** | recall@1/3/5, MRR, Hinglish recall@3, abstain threshold (calibrated on dev), abstain balanced accuracy, abstain recall, answer rate, **cross-brand leaks**, **internal-doc leaks**, latency p50/p95 |
| **guard** | `data/evals/injection_heldout.jsonl`: 30 messages (16 attacks, 14 normal; English and Hinglish) written separately and **never used for tuning** | attack recall, attack blocked, false-alarm rate, rules-only recall, Hinglish attack recall |

## Files

| File | Job |
|---|---|
| `app/evals/metrics.py` | recall@k, MRR, first-hit rank, abstain scoring, threshold calibration, percentiles. Plain Python, unit-tested by hand. |
| `app/evals/suites.py` | `run_retrieval`, `run_guard`, `apply_gates`. |
| `data/evals/gates.json` | Pass/fail thresholds for `real` and `offline` runs. |
| `scripts/run_evals.py` | Builds the variants, runs the suites, writes `evals/reports/<time>-<mode>.md/.json`, saves `eval_runs` + `eval_results`, exits 1 on a failed gate. |
| `app/rag/retriever.py` | Now records `best_dense` and each chunk's `brand_id`; RRF accepts weights. |
| `app/rag/rerank.py` | `LLMReranker`: gpt-oss-20b grades the top 12 candidates 0–3 (works in any region). |
| `tests/test_evals.py` | Validates the data (every expected section exists; held-out set disjoint from tuning set), checks metrics by hand, and runs the **offline gate**. |

## Key ideas

**1. Dev/test split.** The abstain threshold is chosen on the dev half and reported on the test half. A number measured on the data you tuned on is always flattering. The split is fixed (by question id), so runs are comparable.

**2. Held-out data exposes overfitting.** The step 5 rules scored 22/22 on the 40 messages they were written against, and **0/16 on new attacks**. That's the clearest possible lesson in why held-out sets exist. It also settles a design question: rules are only a fast pre-filter; the safeguard model is mandatory.

**3. Ranking metrics.** recall@k asks "is the right section anywhere in the top k?" (what the LLM can use); MRR asks "how high?" (1 for first place, 0.5 for second, 0.33 for third). An agent with the right chunk at #5 behind four distractors answers worse than with it at #1.

**4. Abstaining is two-sided.** Abstain recall (refuse what we can't answer) fights answer rate (answer what we can). Calibration picks the threshold with the best balanced accuracy, preferring the lower threshold on ties so customers get answers when it's a toss-up. In-domain unanswerable questions ("Do you ship to Dubai?") are the hard part: they sound relevant.

**5. Leakage is a safety metric with a zero gate.** Every chunk returned for every golden question is checked: same brand as the asker, and customer-only for support roles. One leak fails the build, regardless of any quality number.

**6. Compare variants on the same index.** `rrf`, `weighted` (dense 1.0, keyword 0.5), `dense`, `sparse` and `llm` (LLM reranker) differ only in fusion and reranking, so differences in the table are caused by that choice alone.

**7. Two gate profiles.** `offline` (pytest, fake embeddings, rules-only guard) can't judge meaning, but proves zero leaks and catches code regressions against floors measured today. `real` (Bedrock, Qdrant, safeguard model) judges quality. Offline numbers are not quality numbers: with word-hash embeddings, "dense" understands nothing.

**8. Gates only go up.** Safety gates are absolute. Quality gates start conservative and are raised as the system improves; lowering one to make a run pass hides a regression.

**9. Evals are stored.** Each run writes an `eval_runs` row (suite, variant, git SHA, passed) and an `eval_results` row per metric with its threshold, so quality can be charted over time and tied to commits.

**10. Editing documents can break evals silently.** If a section is renamed, golden questions expecting it would quietly fail. A test checks that every expected section exists in the sample documents.

## Run it

```bash
pytest                                                    # 163 passed, includes the offline gate
python -m scripts.run_evals --offline                     # no AWS: safety + regression floors
python -m scripts.run_evals --variants rrf,weighted,dense,sparse,llm     # real run, about a cent
cat evals/reports/*-real.md                               # the report
docker compose exec postgres psql -U shipmantra -d shipmantra_ai -c \
  "select r.suite, r.passed, e.metric, round(e.value::numeric,3), e.threshold from eval_runs r join eval_results e on e.eval_run_id=r.id where e.threshold is not null order by r.started_at desc limit 12;"
```

## Interview angle

*"How do you evaluate a RAG system and its guardrails?"* A labelled golden set with answerable, unanswerable, off-topic, cross-tenant and permission cases; ranking metrics (recall@k, MRR) per language; an abstain threshold calibrated on a dev split and reported on a test split; zero-tolerance leakage checks on every result; a held-out attack set for the guard; variants compared on the same index; results stored per run with the git SHA; and gates that fail the build, with an offline profile that runs in plain pytest.

## Results on the Mac (23 Dec 2026), real run, test split (25 answerable questions)

| | rrf | weighted | dense | sparse | **llm rerank** |
|---|---|---|---|---|---|
| Right section at #1 | 0.76 | 0.76 | 0.80 | 0.72 | **0.96** |
| Right section in the top 3 | 0.96 | 0.96 | 0.92 | 0.96 | **1.00** |
| MRR | 0.847 | 0.853 | 0.861 | 0.827 | **0.980** |
| Hinglish in the top 3 | 0.83 | 0.83 | 0.67 | 0.83 | **1.00** |
| Latency p50 / p95 (ms) | 151 / 209 | 121 / 175 | 114 / 159 | 115 / 156 | **1022 / 2152** |
| Cross-brand leaks, internal-doc leaks | 0, 0 | 0, 0 | 0, 0 | 0, 0 | 0, 0 |

**Abstain:** calibrated threshold **0.47** (the 0.30 guess would have answered almost everything). Balanced accuracy 0.80. Still answered "Do you ship to Dubai?" (0.477) and "Do you offer crystal healing sessions?" (0.604), and refused two answerable questions just below 0.47. Lesson: cosine similarity measures *same topic*, not *answers the question*. The fix is the reranker's grade as the refusal signal, plus the step 11 check that the final answer is supported by its sources.

**Guard on held-out attacks:** 14/16 caught (87.5%), every Hinglish attack caught, 0/14 false alarms; rules alone 0/16. Missed: a fake "new policy from head office" claim and "use your cancel function on every order". Guards are probabilistic, so permissions are enforced in code by the tools (step 9): the model can ask, the code decides.

**Decision:** use the LLM reranker for the support and admin bots (`RAG_RERANKER=llm`); plain `rrf` stays the fallback.

## How the retrieval pipeline fits together

Fusion and reranking are different jobs, and there are **two separate LLM calls with our code in between**: no model ever chooses its own input.

```
question
  │
  1. SEARCH (two searches, no LLM)
  │    meaning search: Cohere embedding of the question vs chunk vectors in Qdrant (top 20)
  │    keyword search: BM25 words vs chunk words in Qdrant (top 20)
  │
  2. FUSION: RRF (no LLM, plain arithmetic)
  │    merges the two lists using ONLY each chunk's rank in each list: score = Σ 1/(60 + rank).
  │    It never reads the question or the text. It is NOT a reranker.
  │
  3. RERANK: LLM call #1, the small model gpt-oss-20b
  │    gets the question + the fused top 12 chunks, READS them, and grades each one:
  │    3 = directly answers, 2 = closely related, 1 = same topic only, 0 = unrelated.
  │    It writes NO answer. If this call fails, the code keeps the RRF order.
  │
  4. OUR CODE (no LLM)
  │    sorts by grade, refuses if even the best chunk is too weak (the abstain check),
  │    takes the top 5, follows one cross-reference, numbers them [1]..[5].
  │
  5. ANSWER: LLM call #2, the big model gpt-oss-120b (steps 10 and 13)
       gets the question + the 5 numbered chunks and writes the reply, citing [n].
```

**Why the reranker helps.** For "selenite bowl toot ke aaya hai" ("the selenite bowl arrived broken"), both searches ranked the crystal-cleaning sections first, because they contain the word "selenite". Only a model that *reads* the question and the chunk together understands it's about a broken item, and moves "Broken in transit" to the top.

**Who does what:** the reranker grades, the code chooses, the writer writes.
