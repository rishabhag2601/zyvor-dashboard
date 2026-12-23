# Step 11: The output guard and verifier

**Goal:** nothing reaches a customer unless every claim in it is backed by this turn's evidence (tool results and cited policy text), in the right language, without personal data, promises, or claims that a pending action is done.

**Done when:** `pytest` shows 227 passed (226 plus the Redis test), and `python -m scripts.run_evals` passes the output gates: bad drafts caught ≥ 0.90, good drafts passed ≥ 0.85, both real-session drafts caught.

## Why: the first real session

Step 10's first real conversation auto-sent a reply with gpt-oss's own citation markers (`【3】`), an invented date ("Dec 23–25", miscalculated), and an assumption ("prepaid"). The next reply answered an English question in Hinglish. Details are in `STEP-10.md`. Every one of these is now a test case.

## Where it sits

```
agent writes a draft
   │
   ▼
output_guard ── 1 normalize citations: 【3】 【3†source】 [^3] ［3］ → [3]
   │            2 CODE checks (instant)
   │                empty · too_long · invalid_citation · missing_citation · pii_in_draft
   │                unknown_placeholder · unsupported_date · done_claim · promise · wrong_language
   │            3 LLM #3 verifier (gpt-oss-20b): list every claim → supported by the EVIDENCE?
   │                CODE decides: any unsupported date / number / money / delivery time /
   │                payment / order status / policy / promise claim = fail
   │                verifier down → fail (closed)
   │
   ├─ pass ─────────────────────────────▶ decide (auto-send now REQUIRES a pass)
   ├─ fail, first time ─▶ revise ─▶ agent gets its draft + the exact failures, writes again ─▶ output_guard
   ├─ fail again ───────────────────────▶ decide → needs_approval (the human sees the flags)
   └─ empty ────────────────────────────▶ handoff
```

## LLM vs code

| Part | Who | Job |
|---|---|---|
| Citation normalization, 10 rule checks | code | Fast, exact, explainable; catch format, data and wording problems |
| Claim extraction and support check | **LLM #3** (20B, structured output) | Understands meaning: "7–10 days" vs "2–4 days", "delivered" vs "in transit", an inverted policy |
| Pass/fail, revise or hold | code | Decides what happens, using both |

## Prompt and tool fixes from the session

- The agent is told **today's date** and never to compute calendar dates: quote dates only from tool results, otherwise use durations ("2–4 days after dispatch").
- Reply in the language of the **latest** message; earlier turns don't decide it.
- Cite exactly `[1]`, no other style; request several tools in one turn when needed.
- `get_order` / `my_orders` now return **`payment_type: COD | PREPAID`** (from the courier record, or from Shopify's pending/paid before shipping), so the model never has to guess.

## Files

| File | Job |
|---|---|
| `app/guards/output_guard.py` | `normalize_citations`, `detect_language` (Devanagari / Hinglish word share), `date_keys` (all date formats → (month, day)), promise and done-claim rules, `VerifierResult` schema, `OutputGuard.check()`, `OutputVerdict.feedback()`. |
| `app/agents/support.py` | `output_guard` and `revise` nodes; evidence collected from every tool result; new prompt (support-v2). |
| `app/agents/runner.py` | Output guard wiring; any citation style stripped before sending; output flags saved on the support case; `guard_events` rows with `stage=output`. |
| `app/tools/orders.py` | `payment_type` on every order. |
| `data/evals/output_drafts.jsonl` | 23 labelled drafts: the 2 real ones, 6 more code-detectable bad ones, 7 that only the verifier can catch, 8 good ones. |
| `app/evals/suites.py`, `scripts/run_evals.py`, `gates.json` | `output` suite and gates (real and offline). |
| `tests/test_output_guard.py`, `tests/test_support_graph.py` | Each check alone; the graph replaying the real session (revise → pass), verifier rejection, wrong language, verifier outage. |

## Key ideas

**1. A check that finds nothing must not pass.** The step 10 citation check saw no `[n]` (they were `【n】`) and treated "nothing to verify" as success. Now citations are normalized first, and a policy answer with no citation fails (`missing_citation`).

**2. Two layers with different strengths.** On the labelled drafts, code checks catch every problem they're designed for (8/8, including both real ones) with no false alarms on good drafts, and miss all 7 semantic errors (wrong delivery time, wrong status, inverted policy). Only a model that reads the evidence catches those. Neither layer alone is enough.

**3. Evidence, not the model's memory.** The verifier is given only this turn's tool results and cited source text. A claim is supported only if the evidence states it; a date that *could* be calculated, or an assumption like "prepaid", is unsupported.

**4. Code makes the final call.** The verifier returns claims with a kind and supported/not; code decides which kinds are critical. "Happy to help" being "unsupported" doesn't matter; "COD order" does.

**5. Dates are special.** Models are bad at calendar arithmetic and customers act on dates. Every calendar date in a draft must appear in the evidence (in any format: "26 Dec", "26/12", "2026-12-26T11:00"), while ranges like "2-4 days" are not dates. The regex was tested on exactly these traps.

**6. One revision, with specific feedback.** "Your reply failed: unsupported_date, unsupported payment: 'prepaid order'" gives the agent a fair chance to fix itself. It often can, and if not, a human gets the draft with the reasons attached instead of starting from nothing.

**7. Fail closed.** If the verifier can't run, nothing is auto-sent: the draft waits for a human.

**8. Fix the cause, not only the symptom.** The "prepaid" guess came from the tool returning `PENDING` without saying it means COD. The tool now states `payment_type`, so the model has nothing to guess. The guard still checks.

**9. Don't over-block.** A guard that blocks good replies sends everything to humans. The eval measures `good_passed` too; two of my own "good" examples turned out to contain unsupported details (a "48 hours" not in the evidence, an "on hold" inference), which shows how easy it is to slip a claim in.

**10. Recorded.** Every verdict is a `guard_events` row (`stage=output`, pass/fail, failure codes), and the failures are saved on the support case, so the review screen (step 12) can show the human exactly why a draft was held.

## Run it

```bash
uv pip install -e ".[dev]"
pytest                                            # 227 passed
python -m scripts.run_evals                       # retrieval + guard + output, real models
python -m scripts.support_chat --brand zyvor --auto
```
Try again: "bhai mera order kab aayega?", "can I return earrings?", "when will my parcel arrive? give me the exact date".

## Interview angle

*"How do you stop an LLM from saying something wrong to a customer?"* Ground every reply in this turn's evidence; normalize and validate citations; deterministic checks for PII, dates, promises and claims that pending actions are done; an LLM verifier that extracts claims and checks each against the evidence, with code deciding which claim kinds are critical; one revision with specific feedback; fail closed; measure both bad-draft recall and good-draft pass rate on labelled drafts that include real failures.
