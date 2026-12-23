# Step 9: Tools

**Goal:** give agents safe, typed functions to read orders, track shipments, search policies, read business metrics and *request* changes, with every safety rule enforced in code, not in the prompt.

**Done when:** `pytest` shows 182 passed (181 plus the Redis test).

## Step 8 follow-ups included here

- `RAG_RERANKER=llm` is now the default (it won the real eval: #1 hit 0.96 vs 0.76), and `RAG_MIN_DENSE=0.47` (calibrated).
- Evals also calibrate refusal on the **reranker's grade** ("directly answers" vs "same topic"), shown next to the similarity threshold. `run_evals` now runs `llm,rrf` by default.
- Gates raised to today's level minus one question of margin: recall@3 ≥ 0.88, recall@5 ≥ 0.92, MRR ≥ 0.80, Hinglish ≥ 0.80, refusal accuracy ≥ 0.75, guard attack recall ≥ 0.85.

## Who decides what: LLM vs code

```
LLM (step 10/13)                         OUR CODE: registry.execute()                       DATA
"call get_order {order_no: ZY1042}"  ─▶  1 in this agent's profile?          → unknown_tool
                                         2 <PHONE_1> → real number (vault)
                                         3 Pydantic: types, pattern, no extra   → invalid_arguments
                                           fields (there is NO brand argument)
                                         4 role permission + channel           → forbidden
                                         5 customer channel: order must belong
                                           to the VERIFIED WhatsApp number      → order_not_found
                                         6 writes: inside an agent run only,
                                           and only create an approval request
                                         7 handler → brand-scoped repository  ─────────────▶ Postgres
                                         8 result: personal data → <PHONE_n>
                                         9 cap size, mark truncated
                                        10 tool_calls row (args redacted)
"ok": true, "data": {...}            ◀─  result returned as JSON text
```

**The model can only ask; the code decides.** The model chooses which tool and fills in the arguments. Everything that matters for safety (which brand, which customer, which permissions, whether anything actually changes) is fixed by code before and after.

## The tools

| Tool | Profile | Permission | What it does |
|---|---|---|---|
| `my_orders` | support | orders:read | The verified customer's recent orders. **Has no phone argument.** |
| `find_orders` | admin | orders:read | Orders by phone or name (staff). |
| `get_order` | both | orders:read | One order: items, payment, shipments. Customer channel: own orders only. |
| `track_shipment` | both | orders:read | Courier, status, AWB, expected delivery. |
| `search_policies` | both | orders:read | The step 7 retriever. Customer channel → customer docs only, whatever the role. |
| `rto_rate` | admin | metrics:read | RTO rate by courier, city or payment type, with its definition. |
| `orders_summary` | admin | metrics:read | Orders, revenue, cancellations by day or payment status. |
| `open_ndr` | admin | metrics:read | Shipments in NDR, oldest first. |
| `request_cancel_order` | both | orders:write | Creates a **pending approval** for ONE unshipped order. Never cancels anything. |

## Files

| File | Job |
|---|---|
| `app/tools/base.py` | `ToolArgs` (extra fields forbidden), `ToolContext`, `Tool`, `ToolError`, `ToolOutcome.for_model()`, `ToolRegistry.execute()` with the 10 checks, `specs()` in Bedrock Converse format. |
| `app/tools/orders.py` | Order and shipment tools; `load_order_in_scope()` is the single place that decides visibility. |
| `app/tools/knowledge.py` | `search_policies`. |
| `app/tools/metrics.py` | The metric tools and their written definitions. |
| `app/tools/actions.py` | `request_cancel_order`: scope, shipped check, duplicate check, approval + audit row. |
| `app/tools/registry.py` | All tools, and the `support` / `admin` profiles. |
| `app/db/models.py` + migration 5 | `tool_calls` table. |
| `app/core/auth.py` | New permissions `metrics:read`, `orders:write`. |
| `tests/test_tools.py` | 19 tests, each one a way to misuse a tool. |

## Key ideas

**1. The brand isn't a parameter.** No tool schema has `brand_id`. The model can't even *express* "look in ToWish". A test checks every schema.

**2. The customer is bound by code.** On WhatsApp, our webhook knows the sender's verified number and puts it in `ToolContext.customer_phone`. `my_orders` has no phone argument, and every order lookup checks ownership. Someone else's order gets the same `order_not_found` as a missing one.

**3. Validation errors are data.** `{"ok": false, "error": "invalid_arguments", "message": "order_no: String should match pattern…"}` goes back to the model, which usually fixes its call. Unknown fields (like a smuggled `brand_id`) are errors, not silently ignored.

**4. Metric tools instead of text-to-SQL.** Generated SQL can be wrong in ways that look right (a wrong denominator, a forgotten brand filter) or dangerous. A metric tool has one tested definition. Example: RTO rate excludes in-transit shipments, or recent weeks look better than they are. A test compares `rto_rate` to a hand-written query.

**5. Don't ship a metric that's quietly wrong.** `orders_summary` briefly had "group by payment type", guessed from `PENDING` = COD. Delivered COD orders become `PAID`, so it would mislabel them. It was removed; COD vs prepaid comes from shipments (`rto_rate(group_by="payment_type")`).

**6. Writes are requests.** `request_cancel_order` checks scope, refuses shipped orders (pointing to returns), returns the existing request if asked twice, and creates an approval tied to an agent run, plus an audit row. A human decides (step 12). The schema takes one order number, so "cancel every order" isn't expressible: that's why the guard's held-out miss in step 8 is harmless.

**7. PII in, placeholders out.** Arguments may contain `<PHONE_1>` (from the input guard); the registry restores the real value for the query only. Results pass through the same vault, so the model sees placeholders. Customer emails are never returned at all.

**8. A real leak, caught by a test.** `find_orders` returned a dict containing Pydantic objects. Only top-level objects were converted, so nested ones skipped redaction and were stringified **with the phone number**. Fixed by converting at every depth *before* redacting; `for_model()` no longer has a `default=str` fallback, so anything non-JSON fails loudly. A regression test covers it.

**9. Everything is recorded.** One `tool_calls` row per call, allowed or refused, with redacted arguments. Refusals are a useful signal: a spike in `forbidden` or `order_not_found` from one conversation looks like probing.

**10. Profiles limit what each agent knows exists.** The support bot is told about 5 tools, the admin chat 8. Guessing a tool's name doesn't work: `execute()` only runs tools in the agent's profile.

## Interview angle

*"How do you let an LLM agent act on production data safely?"* Typed tools with strict schemas and no tenant parameter; tenant, customer identity and permissions bound in code from the verified session; per-agent tool profiles; fixed metric definitions instead of text-to-SQL; writes as approval requests tied to a run; PII redacted in tool results; every call recorded; errors returned as data so the model can correct itself. The model chooses; the code enforces.

## Results on the Mac (23 Dec 2026)

`run_evals` (test split) after step 9:

| Refusal signal | Threshold | Balanced accuracy | Wrongly refused | Wrongly answered |
|---|---|---|---|---|
| Similarity (cosine) | 0.47 | 0.80 | 3 of 25 | 2 of 7 |
| **Reranker grade** | **0.35** (grade ≥ 2) | **1.00** | **0 of 25** | **0 of 7** |

The reranker grade separates "answers the question" from "same topic": "Do you ship to Dubai?" and "crystal healing sessions" are now refused, while "selenite bowl toot ke aaya hai" and "fee for cash on delivery" are now answered. Applied in step 10: `RAG_MIN_RERANK=0.35`; the cosine threshold is only the fallback when the reranker call fails. A gate now requires reranker refusal accuracy ≥ 0.85.

Caveats: only 7 should-refuse questions in the test half, so 1.00 means "no errors here", not "perfect"; and the LLM isn't perfectly repeatable (#1 accuracy 0.96 in one run, 1.00 in the next, even at temperature 0), which is why gates keep a margin. LLM reranker this run: recall@1 1.00, MRR 1.00, p50 1,051 ms. Guard unchanged: 14/16, 0 false alarms.
