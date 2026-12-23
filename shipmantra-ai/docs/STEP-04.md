# Step 4: The LLM gateway

**Goal:** one place where every model call goes, so routing, retries, fallback, structured output and cost tracking are done once, correctly, for the whole app.

**Done when:** `pytest` shows 84 passed, and `python -m scripts.llm_smoke` makes one real Bedrock call that returns a validated object and its cost.

## The flow of one call

```
gateway.complete(tenant, step="classify", schema=Intent, messages=[...])
   │
   ├─ 1. ROUTE     settings.llm_routes["classify"]  →  [gpt-oss-20b, gpt-oss-120b]
   │
   ├─ 2. CALL      BedrockProvider → boto3 bedrock-runtime  converse()
   │       ├─ ThrottlingException / 5xx / timeout → wait 0.5s, 1s (+ jitter) → retry same model (max 2)
   │       └─ ValidationException / AccessDenied   → no retry, go to the next model
   │
   ├─ 3. FALLBACK  next model in the route
   │
   ├─ 4. STRUCTURE schema → JSON instruction added to the system prompt
   │       ├─ parse (strip ``` fences) + validate with Pydantic
   │       └─ invalid → send the model its reply + the exact error, once ("repair")
   │
   └─ 5. ACCOUNT   every provider call → one llm_calls row
                   brand, step, provider, model, ok/error, attempt, fallback,
                   tokens, cost_usd, latency_ms, request_id
```

## Files

| File | Tool | Job |
|---|---|---|
| `app/llm/types.py` | dataclasses | `Message`, `ProviderResult`, `LLMResponse`, and the errors: `ProviderError(retryable)`, `LLMUnavailable`, `StructuredOutputError`. |
| `app/llm/providers.py` | **boto3** (Bedrock Converse API), **httpx** | `BedrockProvider` and `OpenAICompatProvider` (Ollama, vLLM). The only code that knows any vendor API. |
| `app/llm/pricing.py` | | USD per million tokens per model. Local models cost 0 per token. |
| `app/llm/gateway.py` | Pydantic | Routing, retries with backoff and jitter, fallback, JSON parsing and repair, recording. |
| `app/db/models.py` + migration 3 | SQLAlchemy, Alembic | New `llm_calls` table, indexed by `(brand_id, created_at)` for daily budgets. |
| `app/api/llm.py` | FastAPI | `GET /v1/llm/usage?days=7`: calls, tokens, cost and latency per model, for your brand only (owner or manager). |
| `scripts/llm_smoke.py` | | One real Bedrock call to check your AWS setup. |
| `tests/test_llm_gateway.py` | pytest, **botocore Stubber**, **httpx.MockTransport** | 21 tests; no real model is ever called. |
| `tests/test_no_secrets.py` | `re` | Fails if an AWS key or private key appears anywhere in the repo. |

## Key ideas

**1. Credentials never touch the code.** boto3 looks for credentials in a fixed order: environment variables, then `~/.aws/credentials` (our `shipmantra` profile), then the server's **IAM role**. On your Mac it uses the profile; in production the server gets a role and there is no key file at all. The repo only knows the profile *name*.

**2. Converse API.** Bedrock's `converse()` has the same request and response shape for every model (gpt-oss, Claude, Llama, Nova). Changing model is a one-line config change.

**3. gpt-oss "thinks" first.** Its reply contains `reasoningContent` blocks, then `text`. We keep only `text`, but we still pay for the reasoning tokens, which is why `max_tokens` needs headroom (the smoke test uses 800).

**4. Retry only what can succeed.** Throttling, 5xx and timeouts are temporary: retry. A bad request or missing model access will fail the same way every time: don't retry, fall back. boto3's own retries are switched off (`max_attempts=1`) so every attempt is visible in our logs and table.

**5. Exponential backoff with jitter.** Waiting 0.5s, 1s, 2s gives the service time to recover; the random extra stops 50 workers that were throttled together from all retrying at the same instant.

**6. Fallback ≠ retry.** Retry = same model again. Fallback = a different model. Routes are per step: classification starts on the cheap 20B model, replies on the 120B.

**7. Structured output with repair.** Models add prose or code fences, or miss a field. We extract the JSON object, validate it with Pydantic, and if it fails we show the model its own reply plus the exact validation error once. Most mistakes are fixed by that single retry; if not, the next model is tried, then `StructuredOutputError`.

**8. Account for every call, including failures.** Each attempt is a row, written in its own transaction so it survives even if the request fails. Prompts and replies are *not* stored here (they contain customer data); step 15 adds traces with redaction.

**9. Testing without the network.** `botocore.stub.Stubber` makes the real boto3 client return a canned response and checks the exact request we sent; `httpx.MockTransport` does the same for Ollama. The gateway itself is tested with a scripted fake provider, so every retry and fallback path is deterministic.

**10. Region: Mumbai (`ap-south-1`).** `aws bedrock list-foundation-models --by-provider openai` showed gpt-oss in both Oregon and Mumbai. We use Mumbai: customer messages stay in India (helps with the DPDP Act) and calls are faster from Gurugram. The region is set by `AWS_REGION`, not by the profile's default region.

**11. Least-privilege IAM (do this before production).** The key should only be able to call the models we use:
```json
{"Version": "2012-10-17", "Statement": [{"Effect": "Allow",
  "Action": ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
  "Resource": ["arn:aws:bedrock:ap-south-1::foundation-model/openai.gpt-oss-120b-1:0",
               "arn:aws:bedrock:ap-south-1::foundation-model/openai.gpt-oss-20b-1:0"]}]}
```
(`converse()` is authorized by the `bedrock:InvokeModel` permission.)

## Run it

```bash
aws sts get-caller-identity --profile shipmantra     # your AWS profile works
alembic upgrade head                                 # migration 3: llm_calls
python -m scripts.llm_smoke                          # one real call (< $0.001)
TOKEN=$(python -m scripts.make_token owner@zyvor.example.com zyvor)
curl -s "localhost:8000/v1/llm/usage?days=1" -H "Authorization: Bearer $TOKEN"
```

## Interview angle

*"How do you make LLM calls reliable and affordable in production?"* One gateway with per-step routes (cheap model for easy steps), retries with backoff and jitter only for transient errors, fallback to another model, schema-validated structured output with a single repair turn, and every call recorded with tokens, cost and latency per tenant, which feeds budgets and alerts.

## Results on the Mac (23 Dec 2026)

First real call (`python -m scripts.llm_smoke`), message *"bhai mera order kab aayega? 4 din ho gaye"*:

| | |
|---|---|
| Model chosen | `bedrock:openai.gpt-oss-20b-1:0` (the `classify` route starts on the small model) |
| Result | `intent='where_is_my_order'`, `confidence=0.95`, valid on the first try (no repair) |
| Tokens / cost | 187 in, 114 out, **$0.000047** (about 21,000 classifications per dollar) |
| Latency | 730 ms at Bedrock (`llm_calls.latency_ms`), 820 ms end to end in the gateway |

**Lesson: closed lists, not free text.** The model answered `language='Hindi'` instead of `hinglish`. The schema used plain `str`, so the allowed values lived only in a code comment the model never sees. The fix (now in the script) is `Literal["en", "hi", "hinglish"]`: the values go into the JSON schema, Pydantic rejects anything else, and the repair turn tells the model the allowed values. Rule: every field that code branches on is a `Literal` or an `Enum`.
