# Architecture: the whole system on one page

## What it does

A customer writes to a brand ("bhai mera order kab aayega?"). The service answers from that brand's **real order data** and **policies**, in the customer's language, with every claim checked against evidence. It either sends the reply automatically, if the brand allows that kind of message and every check passes, or holds it for a human. One service serves several brands, and no brand can ever see another's data.

## Components

```
                      ┌────────────────────────── FastAPI service ──────────────────────────┐
 dashboard / dev UI ─▶│ auth (JWT, service key) ─▶ TenantContext(brand, role)              │
                      │                                                                      │
                      │ SupportRunner                                                         │
                      │   input guard ─▶ LangGraph support graph ─▶ reply / draft / handoff  │
                      │                   classify · agent ⇄ tools · output guard · decide   │
                      │                                                                      │
                      │ LLM gateway ── routing, retries, fallback, structured output, cost ──┼─▶ Amazon Bedrock (ap-south-1)
                      │ Retriever ──── dense + BM25 ─▶ RRF ─▶ LLM rerank ─▶ abstain ─────────┼─▶ Qdrant
                      │ Tool registry ─ 9 typed tools, profiles, permissions, PII vault ─────┼─▶ PostgreSQL
                      │ Guards ─────── input (rules + safeguard), output (rules + verifier)  │─▶ Redis (limits, vaults)
                      │ Evals ──────── golden sets, held-out attacks, labelled drafts, gates │
                      └──────────────────────────────────────────────────────────────────────┘
```

## The models, and what each may decide

| Call | Model | Decides | Doesn't decide |
|---|---|---|---|
| Input safety check | gpt-oss-safeguard-20b | is this message an attack? (with a written policy) | anything about the reply |
| Classify | gpt-oss-20b | intent, language, needs a human (closed lists) | the route (code reads its output) |
| Rerank | gpt-oss-20b | how well each passage answers the question (0–3) | which brand or audience is searched |
| Agent | gpt-oss-120b | which tools to ask for; the reply's wording | whether a tool runs, for whom, or what it returns |
| Verifier | gpt-oss-20b | whether each claim is supported by the evidence | pass/fail (code decides which claims are critical) |
| Embeddings | Cohere Embed Multilingual v3 | vectors for documents and questions | — |

**Code decides everything else:** routing between graph nodes, tool permissions, brand and customer binding, approvals, and whether to send or hold.

## Layers of safety

| Layer | Stops |
|---|---|
| Auth + `TenantContext` | One brand reading another's data (brand comes from the verified token, never the request or a model) |
| Input guard | Floods, loops, raw PII reaching models, known and novel prompt injection |
| Retrieval filters | Internal SOPs reaching the customer bot; other brands' documents |
| Tool registry | Unknown tools, bad arguments, missing permissions, someone else's order, writes outside a run, PII in results |
| Approval-only writes | Any real change without a human ("cancel every order" isn't even expressible) |
| Output guard | Invented dates, unsupported claims, broken citations, promises, PII, wrong language |
| Decide node | Auto-send unless the brand allows the intent, the daily budget allows it, and every check passed |
| Fail toward a human | Outages, loop limits, failed checks and crashes all end in a polite handoff, recorded |

## Measured (23 Dec 2026, sample data, real models)

| What | Result |
|---|---|
| Retrieval with LLM rerank (test split, 25 answerable) | right section at #1: **1.00** (0.76 without the reranker); MRR 1.00; Hinglish 1.00 |
| Refusing questions the documents don't answer | reranker grade: balanced accuracy **1.00**; cosine threshold: 0.80 |
| Cross-brand leaks / internal-document leaks | **0 / 0** on every golden question |
| Input guard on never-seen attacks | **14/16** caught (regex rules alone: 0/16); 0 false alarms on 14 normal messages |
| Output guard, code checks only | 8/8 code-detectable bad drafts caught (incl. both real ones); 0/8 good drafts blocked; semantic errors left for the verifier |
| Cost per customer message | about $0.0005–0.0015 |
| Latency per customer message | 3–8 s (embedding ~0.1–0.2 s, rerank ~1 s, each model call ~0.7–2 s) |

## Data

- **PostgreSQL:** brands, users and roles, orders, shipments, documents (sync state), `agent_runs`, `llm_calls`, `tool_calls`, `guard_events`, `support_cases`, `approvals`, `audit_log`, `eval_runs`/`eval_results`. Every tenant table has `brand_id`.
- **Qdrant:** `brand_docs__cohere-embed-multilingual-v3__h1`, with a dense vector and a BM25 sparse vector per chunk, and a payload of brand, audience, section and refs.
- **Redis:** rate and loop counters (hashed customer ids), per-conversation PII vaults (24 h).
- **LangGraph checkpoints:** in memory for now (redacted state only); moving to Postgres is part of step 12.

## Not built yet

Step 12 (WhatsApp webhook, queue, real approval flow), step 13 (admin chatbot), step 14 (evals v2 with judges and a red-team set), step 15 (tracing, budgets, kill switch), step 16 (NDR workflow), step 17 (CI, deployment, load test). See the roadmap in the README.
