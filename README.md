# Zyvor Voice Agent — Plivo + OpenAI Realtime (Pipecat)

A separate Python service from the Next.js dashboard (`~/zyvor-dashboard`). Phase 1 (2026-09-22) proved Plivo↔OpenAI Realtime works end-to-end. **Phase 2 (2026-09-22)**: ported the real Simran COD-confirmation persona/policy and wired the dashboard's existing `order-lookup`/`product-search` tool endpoints as OpenAI Realtime function calls, plus per-call order variables (`customer_name`, `order_id`, `item_name`, `item_category`, `cod_amount`) passed through from `/start`. Still **not** wired: the dashboard's `OrderCall`/outcome-webhook side (Phase 3) — the agent speaks a confirm/cancel acknowledgement but doesn't write anything back to `zyvor-dashboard` yet. This is a completely separate, independent system from the existing Sarvam-based voice agent (`zyvor-dashboard/lib/voiceAgent/`) — not a replacement (yet).

Built from pipecat-ai's own maintained examples:
- Transport/server wiring: [`pipecat-examples/plivo-chatbot/outbound`](https://github.com/pipecat-ai/pipecat-examples/tree/main/plivo-chatbot/outbound)
- OpenAI Realtime service usage: [`pipecat/examples/update-settings/llm/llm-openai-realtime.py`](https://github.com/pipecat-ai/pipecat)

## What's here

- `bot.py` — the Pipecat pipeline: Plivo transport in/out, `OpenAIRealtimeLLMService` in the middle (handles STT+LLM+TTS+VAD in one). Real Simran system prompt, filled in per-call from order data; two tools wired (`order_lookup`, `product_search`).
- `tools.py` — thin `aiohttp` client for the dashboard's `/api/voice-agent/{order-lookup,product-search}` endpoints (same auth header as the Sarvam agent, `X-Sarvam-Secret`, reused secret value — see Env vars below).
- `server.py` — FastAPI server: `POST /start` (trigger a real outbound call, now accepting this call's order data), `GET /answer` (XML Plivo fetches on pickup, re-embeds the order data into the WebSocket URL), `GET /health`, and the `/ws` WebSocket that decodes the order data and bridges Plivo's media stream into `bot.py`.
- `venv/` — Python 3.12 virtualenv (gitignored). Installed: `pipecat-ai[websocket,openai,runner]`, `fastapi`, `uvicorn[standard]`, `aiohttp`, `python-dotenv`, `loguru`. Deliberately **no** `silero` extra — that pulls in `torch` (large, and this box is memory-constrained, see `zyvor-dashboard/CLAUDE.md`'s own notes on that) and isn't needed: OpenAI Realtime does its own server-side VAD/turn-detection, so no local VAD analyzer is required.
- `recording.py` — Plivo Record API client (`start_recording()`), triggered from `/answer`.
- `storage.py` — `calls.db`, a small local sqlite log (stdlib, no new dependency) of every call + its recording, keyed by `call_uuid`.
- `.env` — real secrets (gitignored). `.env.example` — the template, committed.
- `calls.db` — sqlite file (gitignored, local call/recording log — see "Call recording" below).

## Call recording (2026-09-22)

Every outbound call is now recorded via Plivo's **Record API** (not Record-XML-inside-`<Dial>` — doesn't fit our audio-streaming setup): `POST /v1/Account/{auth_id}/Call/{call_uuid}/Record/`, `file_format=mp3`, fired from `/answer` the moment a real `CallUUID` exists (the call is already answered by the time Plivo fetches `/answer` — exactly the Record API's precondition). Fired as a background task so it never delays the greeting. Recording auto-stops when the call ends.

**Where recordings live**: Plivo's own system is the source of truth for the actual audio — `https://api.plivo.com/v1/Account/{auth_id}/Recording/` (same data Plivo Console → Voice → Recordings shows). This service's `calls.db` mirrors the URL locally, keyed by `call_uuid` (not `order_id` alone — an order can be called more than once, each real call gets its own recording):
- `GET /calls` — every call this service has placed, with recording info once known.
- `GET /calls/{call_uuid}` — one call's full row, including the raw callback payload.

**How the URL gets captured**: `POST /answer` → real `call_uuid` known → `start_recording()` fires → Plivo's own response already gives a `recording_id`/`url` (`storage.save_recording_started`) → once the file is actually ready, Plivo POSTs the real URL + duration to our `/recording-callback` → `storage.save_recording_result` finalizes the row.

**Real Plivo callback shape, confirmed live 2026-09-22 (not what the docs page suggested)**: the callback body is `{"response": "<JSON-encoded string>"}` — one level nested — and the fields *inside* that string are lowercase snake_case (`call_uuid`, `record_url`, `recording_id`, `recording_duration_ms`, `message`), **not** the PascalCase (`CallUUID`, `RecordUrl`, ...) the separate XML Record-*verb*'s callback docs describe (a different, unrelated callback). `/recording-callback` unwraps `response` first, with a flat-body fallback in case the shape ever varies, and always stores the full raw payload regardless of what could be extracted.

**Verified live, real call** (order `#3107`, call_uuid `08375038-1622-4a4f-ab4a-35acd018d1e5`, 2026-09-22): real recording, mp3, 59.26s — confirmed independently via Plivo's own `Recording/` API (proves Plivo Console visibility without needing a browser) AND via `GET /calls/08375038-...` showing the same `recording_url`/`recording_duration_ms` captured locally. One real bug caught and fixed by this exact live callback: the first version of `/recording-callback` looked for flat PascalCase fields, so this real payload fell into the "no CallUUID found" fallback path (a stray `unknown-...` row) instead of attaching to the real call — fixed once the real shape was seen, re-verified by replaying the exact captured payload against the fixed handler and confirming it now merges into the correct `call_uuid` row. Two earlier test-call attempts (`59bf63c2`, `5e8a889c`) hit a real Busy Line (Plivo's own CDR confirms `hangup_cause_name: "Busy Line"`) and never got answered at all — `/answer` never fired for those, so nothing was actually tested by them; unrelated to this code.

## Phase 2 — the Simran agent

**Prompt** (`bot.py`'s `SYSTEM_PROMPT_TEMPLATE`), ported from the working Sarvam agent's persona/policy (`zyvor-dashboard/CLAUDE.md`'s Voice Agent section + `docs/zyvor-agent-policy.md`), filled in per-call with real order data via `.format()` — never left generic, since a blank/wrong greeting is exactly the "empty variables" failure mode that broke the original Sarvam CSV-campaign flow:
- Greets by `customer_name`, mentions the `{item_category}` order, asks to confirm.
- States `cod_amount` at the confirmation moment (once the customer engages), not upfront in the opening line — matches the real transcripts' actual flow.
- Two tools: `order_lookup` (price/item/status/delivery questions — scoped to THIS call's order, the model never needs to supply an order number or phone, so it can't get either wrong) and `product_search` (a different product than the one on this order).
- Policy facts baked in verbatim from `docs/zyvor-agent-policy.md`: Delhi-shipped, Bluedart, 2-3 working days, 1 year warranty, water resistant, returns/replacement → the website, support → `support@zyvor.fashion` only, **never** a phone number.
- Full-name-on-request → states `customer_name`.
- Confirm/cancel/unclear handling is **spoken only** — no dashboard write yet (Phase 3): confirms end warmly; cancels get "maine aapka cancellation request note kar liya hai, hamari team ise process kar degi" (never "maine cancel kar diya" — same fix the Sarvam agent needed); unclear gets asked once, not looped; a stalled/silent call ends politely instead of repeating "are you still there?" — these are the same failure modes documented in the Sarvam agent's own prompt-fix history, ported preemptively rather than waiting to hit them again live.
- Never invents data — told explicitly to use tool/variable values only and admit "not available" + point to support otherwise.

**Tools** — plain Python `DirectFunction`s (Pipecat auto-derives the OpenAI function schema from the type hints + docstring, no manual JSON schema needed):
- `order_lookup` — **zero parameters exposed to the model.** `order_id`/`phone` are baked in via a closure (`make_order_lookup_tool()`, called once per call with this call's own data) — since a call is always about exactly one order, letting the model "supply" an order number would only add a way for it to get it wrong.
- `product_search(query: str)` — the one real parameter, matching the dashboard endpoint's own single input field.
- Both just POST to `tools.py`'s `call_zyvor_tool()` and hand the raw JSON response back to the model via `params.result_callback(result)` — same not-found/ok:false shapes `docs/voice-agent-api.md` documents, so the model reacts to `"reason": "not_found"` etc. the same way the Sarvam agent does.

**Verified directly** (read-only, no call needed): `LLMContext(tools=[order_lookup, product_search])` builds a clean `ToolsSchema` (`order_lookup`: 0 params; `product_search`: 1 required `query` string) — confirmed by inspecting the built schema. `tools.py`'s `call_zyvor_tool()` hit the REAL live dashboard endpoints directly (order `#3107`, live `product-search` for "bracelet") and got real data back with the reused auth secret — both endpoints confirmed reachable and correctly authenticated before ever wiring them into a live call.

## Phase 2.1 — refinements from the first real test call (2026-09-22)

Three issues reported after the first Phase 2 test call.

### 1. Greeting delay (~5s) — one real fix applied, honest ceiling below

Traced the exact timeline from a real call's log (`pm2 logs voice-agent`, WebSocket-open to first-audio-out):

| Step | Time | Fixable here? |
|---|---|---|
| WS open → `on_client_connected` | ~1.9s | Partly — see below |
| `on_client_connected` → `LLMRunFrame` queued | ~0ms (already immediate, no added delay) | Already optimal |
| OpenAI Realtime session setup → "Creating response" | ~0.3s | Network round-trip to `api.openai.com`, not ours to shrink |
| First-response TTFB (OpenAI actually generating + synthesizing audio) | ~1.4s | **Not ours** — every turn all call long measured 0.6–2.7s TTFB, not just the first; this is `gpt-realtime-2`'s own inherent per-turn latency |

**Real fix applied**: of that ~1.9s pre-connect window, ~100ms was pure waste — `LLMContextAggregatorPair(context)` with no explicit turn strategy builds pipecat's *default* turn-stop strategy, which eagerly loads a local ONNX model (`LocalSmartTurnAnalyzerV3`, confirmed in the log: "Loading Local Smart Turn v3.x model...") — and then, because `OpenAIRealtimeLLMService`'s "realtime_service_mode" is auto-detected a few lines later, that entire strategy gets thrown away and replaced with `ExternalUserTurnStrategies` (turn-taking driven by OpenAI's own server-side VAD, which is what we actually want and already get). So the ONNX model was loaded and never used, every single call. Fixed by passing `LLMUserAggregatorParams(user_turn_strategies=ExternalUserTurnStrategies())` explicitly — confirmed via pipecat's own source (`turns/user_turn_strategies.py`) that this produces the byte-identical end state realtime-mode auto-mutation would have anyway, just without the wasted load. **Verified directly**: re-ran the aggregator construction standalone before/after — the "Loading Local Smart Turn v3.x model" log line is now completely absent.

**The greeting trigger itself was already optimal** — `on_client_connected` (the earliest hook Pipecat exposes) queues `LLMRunFrame()` with zero added delay; there's no artificial wait to remove there.

**Honest ceiling, not fixed**: the dominant ~1.7s of the delay is (a) `OpenAIRealtimeLLMService`'s own WebSocket connect + session negotiation to `api.openai.com` (a real network round-trip, tied to Pipecat's per-call pipeline lifecycle — pre-warming it before Plivo's media stream even opens would need a deeper architecture change, not attempted here) and (b) `gpt-realtime-2`'s own per-turn generation+TTS latency, which measured 0.6–2.7s on **every** turn in the test call, not just the first — meaning this is the model's inherent floor, not a cold-start artifact this bot can warm away. On top of both, there's real Plivo-side ring-to-media-stream-open latency before our own logs even start, invisible to us. **A true ~1 second floor is very unlikely reachable purely from this bot's own code** given `gpt-realtime-2`'s measured per-turn latency alone regularly exceeds that. Net effect of the one fix made: ~100ms shaved, real but modest — flagging this honestly rather than overclaiming a full fix to a target the data shows isn't achievable from our side alone.

### 2. Full prompt — ported, all requested behaviors present

Rewrote `SYSTEM_PROMPT_TEMPLATE` end to end against the explicit checklist. What was added/strengthened vs. the first Phase 2 version (which was missing several of these):
- **"Quality" policy fact** — "Every Zyvor product is built to a high quality standard" (from `docs/zyvor-agent-policy.md` — was omitted before).
- **"Kuch aur jaanna hai?" flow** — new explicit closing step: once confirm/cancel is resolved, ask once whether they'd like to know anything else before ending the call. Was entirely missing before.
- **Casual category lead, strengthened** — now its own named section with the exact "ek {item_category} order kiya tha" phrasing pattern, used both when the customer seems unsure what the call is about AND when asked for the account's full name.
- **No-repeat-question, generalized** — was previously scoped only to the confirm/cancel-unclear case; now a general policy fact ("don't repeat the exact same question turn after turn") covering the whole call, matching the Sarvam agent's own documented "repeats the same confirmation question every turn" bug.
- **Not-reachable, explicitly addressed (as a non-behavior)** — added a line clarifying that a call that never connects isn't something the model handles; that's decided before any conversation exists. Included so the checklist item is answered, not silently skipped, without inventing a nonsensical in-call instruction for a state the model can never actually observe.
- Everything from the first Phase 2 prompt carried over unchanged: greeting/flow, COD-amount-at-confirmation timing, Delhi/Bluedart/2-3 days/1yr warranty/water resistant/returns→website/support→email-only-never-phone, confirm/cancel/unclear spoken-only handling, never-invent-data.

**Full current prompt**: see `bot.py`'s `SYSTEM_PROMPT_TEMPLATE` directly — it's the single source of truth; the version quoted here in an earlier revision of this README went stale the moment the prompt was next edited (see Phase 2.2 below), so it's not duplicated here anymore.

**Trade-off, disclosed**: this prompt is meaningfully longer than the first Phase 2 version (more tokens for the model to process every turn) — in tension with fix #1's latency goal. Went with completeness per this explicit request; flagging that a longer prompt likely adds back some of the latency fix #1 saved, on top of the already-inherent per-turn TTFB floor described above.

### 3. Multi-language (Hindi + English) — prompt-based, same mechanism the Sarvam agent uses

OpenAI Realtime's `SessionProperties` has **no separate language field** — same as Sarvam's platform, language is steered entirely through instructions. Configured via the new `LANGUAGE:` section in the prompt (see above): default Hindi, match the customer's language turn-by-turn, switch again any time they do, never ask which language they prefer.

Two things kept **deliberately unset**, since setting them would break switching:
- `session_properties.audio.input.transcription` — left `None`, so Whisper auto-detects the spoken language per utterance instead of being pinned to Hindi. Pinning this would make English speech transcribe incorrectly.
- No `session_properties.audio.input.transcription.language` override — same reason.

**Reliability**: not independently verified yet on this service — `gpt-realtime-2` is natively multilingual and this is the standard/only configuration lever for it (there's no separate "enable multi-language" toggle to flip), and it's the same category of instruction-only control the Sarvam agent's own confirmed-working Hindi↔English mid-call switching relies on. Real confirmation needs your test call — try switching languages mid-conversation and check whether it follows naturally both directions.

## Phase 2.2 — natural conversation fix (2026-09-22)

Real bug from a Phase 2.1 test call: asking a plain question ("website ka naam kya hai?") got deflected into COD-amount/confirmation talk, and the agent could offer to cancel the order without the customer asking for it. **Root cause found**: the old prompt's "WHEN THEY ENGAGE (say yes / hesitate / **ask questions**)" line literally instructed the model to pivot to COD amount + confirmation after ANY question — not just genuine confirm-track engagement. Nothing in the prompt forbade offering cancellation either.

Rewrote `SYSTEM_PROMPT_TEMPLATE` around one lead rule up top: answer whatever was actually asked, directly and briefly, then stop and let the customer lead — only move toward confirming when it's genuinely the natural next step (they say yes / sound ready / ask to confirm), never automatically after every reply. Added a separate, explicit hard rule: never offer or mention cancellation unless the customer said so first. Tightened language consistency (stay in whichever language the customer is using, don't drift on your own — ordinary Hindi-English word mixing like "order"/"COD"/"delivery" is normal Hindi speech, not a language switch).

**Verified live** — real call, order `#3107` (which happens to already be `cancelled` in `zyvor.db`, a good stress test): `order_lookup` fired, agent relayed the ACTUAL cancelled status directly ("Is order ka status abhi cancelled dikh raha hai") with **zero** pivot to COD/confirm and **zero** unprompted cancellation offer anywhere in the full transcript — the word "cancelled" only appears relaying the tool's real status, never as an offer from Simran. Stayed in Hindi the whole call, no language drift. Latency: ~2.5s pre-connect + 1.25s first TTFB — roughly the same ballpark as before despite the longer prompt (2172 vs 1249 prompt tokens on the first turn), not meaningfully worse.

**Known gap surfaced while reviewing this test**: this bot has no ASR-to-text capture for the CUSTOMER's side of the call — only `on_assistant_turn_stopped` (Simran's own lines) is logged anywhere. What the customer actually said is only inferable from Simran's replies, never directly readable from logs. Not fixed here (out of scope for this prompt fix) — flagging for whenever real transcript/call-logging (Phase 3-adjacent) gets built.

## Per-call order variables

`POST /start` now accepts the order's data, not just a phone number:

```json
{
  "phone_number": "+917080377454",
  "customer_name": "Rishabh",
  "order_id": "#3107",
  "item_name": "Classic Link Stainless Steel Bracelet for Men",
  "item_category": "bracelet",
  "cod_amount": "699 rupees"
}
```

Only `phone_number` is required — the rest fill in the greeting/context; a bare `{"phone_number": ...}` still works for smoke-testing with a generic greeting. `customer_phone` (used for `order_lookup`'s own phone-verification) is taken from `phone_number` itself — the number being dialed IS the order's phone in every real case, so there's no separate field for it.

**How it's carried through** (same base64-in-query-param technique the original pipecat-examples outbound reference uses, hardened with urlsafe-base64 + percent-encoding since the value now survives two URL hops — into `/answer`'s XML, then into the WebSocket URL Plivo opens from that XML): `/start` → `answer_url?order=<encoded>` → Plivo fetches `/answer` → XML's `wss://.../ws?order=<encoded>` → Plivo opens the WebSocket → `/ws` decodes it into `runner_args.body` → `bot.py` reads `runner_args.body` and both formats the system prompt and builds the `order_lookup` closure from it.

## Env vars

Already set in `.env` on this box:
- `OPENAI_API_KEY` — reused from `zyvor-dashboard/.env.local`'s existing key (same OpenAI account already used elsewhere in Zyvor's stack). Swap it for a dedicated key/project if you'd rather keep Realtime API usage billed separately.
- `OPENAI_REALTIME_MODEL=gpt-realtime-2`
- `OPENAI_REALTIME_VOICE=marin`
- `PORT=7860`
- `PLIVO_AUTH_ID` / `PLIVO_AUTH_TOKEN` / `PLIVO_PHONE_NUMBER` — filled in 2026-09-22 (see Gotchas below for the incident where these first went into the wrong file).
- `ZYVOR_API_BASE=https://tech.zyvor.fashion` — the dashboard's own domain, where the tool endpoints live.
- `ZYVOR_TOOL_SECRET` — **same VALUE** as `zyvor-dashboard/.env.local`'s `SARVAM_TOOL_SECRET`, renamed here since this service isn't Sarvam (the dashboard's `checkSarvamSecret()` only checks the header value, not who's calling). If that secret is ever rotated on the dashboard side, update it here too or `order_lookup`/`product_search` will start failing with `401`.

Edit `/root/voice-agent/.env`, then restart: `pm2 restart voice-agent --update-env`.

## Running

Managed by PM2 as its own process, separate from `dashboard`:

```bash
pm2 list                    # shows both "dashboard" and "voice-agent"
pm2 logs voice-agent        # tail logs
pm2 restart voice-agent --update-env   # after editing .env
```

Started with: `pm2 start venv/bin/python3 --name voice-agent --cwd /root/voice-agent -- server.py`. `pm2 save` has been run so it resurrects on reboot (same PM2 startup service `dashboard` already uses).

Local health check (no Plivo/OpenAI creds needed): `curl http://localhost:7860/health`

## Public URL — DNS + nginx + SSL (steps for you to run)

Plivo needs a real public HTTPS/WSS URL to fetch the answer XML from and to open the media-stream WebSocket to. Chose a dedicated subdomain, `voice.zyvor.fashion`, rather than a path under `tech.zyvor.fashion` — keeps this completely separate from the Next.js dashboard's own nginx routing, no risk of the two colliding.

**1. DNS (do this first, at your DNS provider — not something I can do from this server):**

Add an **A record**: `voice.zyvor.fashion` → `209.38.121.114` (this droplet's IP — same one your other `*.zyvor.fashion` subdomains already point to). Wait for it to propagate (check with `dig voice.zyvor.fashion +short` from your own machine — should return that IP) before running certbot below, or certbot's HTTP-01 challenge will fail.

**2. nginx (I've already written the config file — inert until you enable it):**

I created `/etc/nginx/sites-available/voice.zyvor.fashion` (plain HTTP proxy to `localhost:7860`, same shape as the existing `tech.zyvor.fashion` vhost, with WebSocket upgrade headers and a 1-hour proxy timeout so a live call's WebSocket doesn't get killed mid-conversation by nginx's default 60s timeout). It is **not** symlinked into `sites-enabled` yet — run these once DNS has propagated:

```bash
sudo ln -s /etc/nginx/sites-available/voice.zyvor.fashion /etc/nginx/sites-enabled/voice.zyvor.fashion
sudo nginx -t
sudo systemctl reload nginx
```

**3. SSL (Certbot — same tool your other 4 domains already use):**

```bash
sudo certbot --nginx -d voice.zyvor.fashion
```

Certbot will rewrite the vhost file in place (adds the `listen 443 ssl`, cert paths, and an HTTP→HTTPS redirect block — same shape you'll recognize from `/etc/nginx/sites-available/tech.zyvor.fashion`). Auto-renewal is already handled by the same certbot timer/cron your other certs use — no separate setup needed.

Once that's done, `https://voice.zyvor.fashion/health` should return `{"ok":true,...}` and `wss://voice.zyvor.fashion/ws` is what Plivo's media stream will connect to (server.py builds this URL itself from the request's `Host` header — no hardcoded domain in the code).

## Triggering a test call

**Bare smoke test** (no order data — generic greeting, no real order to reference for tool calls):

```bash
curl -X POST https://voice.zyvor.fashion/start \
  -H "Content-Type: application/json" \
  -d '{"phone_number": "+917080377454"}'
```

**Real order test** (Phase 2 — pass a real order's data so Simran greets correctly, states the right COD amount, and `order_lookup` returns real data for that order):

```bash
curl -X POST https://voice.zyvor.fashion/start \
  -H "Content-Type: application/json" \
  -d '{
    "phone_number": "+917080377454",
    "customer_name": "Rishabh",
    "order_id": "#3107",
    "item_name": "Classic Link Stainless Steel Bracelet for Men",
    "item_category": "bracelet",
    "cod_amount": "699 rupees"
  }'
```

(`#3107` is the project's standing real test order — swap in any real order's actual data. `order_id` should match what you'd pass to the dashboard's own `order-lookup` endpoint.)

This calls Plivo's REST API to dial that number *from* `PLIVO_PHONE_NUMBER`. When you answer, Plivo fetches `/answer`, gets the stream XML (now carrying the order data along), opens the `/ws` WebSocket, and `bot.py` starts talking — Simran should greet you by name, mention the item category, and (once you engage) state the real COD amount. Ask about price/status/delivery to trigger `order_lookup`; ask about a different product (e.g. "kya aapke paas rings hain?") to trigger `product_search`.

**No outbound call needs the domain to resolve for you locally** — Plivo's own servers are what fetch `/answer` and connect to `/ws`, so this only needs to work from the public internet, which the nginx+SSL setup above provides.

**To verify**: `pm2 logs voice-agent` (or read `/root/.pm2/logs/voice-agent-error.log`) shows every `on_assistant_turn_stopped` line with what Simran actually said, plus (once a tool fires) the raw request/response your `order_lookup`/`product_search` calls made — check these against what you actually said/heard on the call.

## Verifying Phase 1 succeeded (done)

1. Phone rings, you answer, Marin greets you in Hindi and holds a short natural conversation, unprompted (agent speaks first — see the greet-first fix, 2026-09-22).

## Verifying Phase 2 succeeds

1. Simran greets you by `customer_name`, mentions the `item_category`, asks to confirm.
2. Once you engage, she states the real `cod_amount`.
3. Ask a price/status/delivery question → `order_lookup` fires, answers with real data for that order (check `pm2 logs voice-agent` for the `[tool] order_lookup(...) -> {...}` line).
4. Ask about a different product → `product_search` fires with real catalog results.
5. Say a clear confirm or cancel → she responds per the OUTCOME HANDLING rules in the prompt (never claims to have "cancelled" anything herself).

**Still not wired** (Phase 3): nothing from this call gets written back to `zyvor-dashboard` — no `OrderCall`, no `VoiceAgentLog`, no outcome webhook. The confirm/cancel handling above is purely conversational for now.

## What's NOT done yet (by design — later phases)

- No dashboard UI/API integration — nothing here calls back into `zyvor-dashboard` to write `OrderCall`, tag the order, or trigger a real cancel. Confirm/cancel is spoken acknowledgement only.
- No call logging/transcript storage on this side (the existing Sarvam agent has `VoiceAgentLog` for this — a Plivo/OpenAI equivalent would come with the dashboard-wiring phase). For now, `pm2 logs voice-agent` / `on_assistant_turn_stopped` + the `[tool] ...` lines are the only record of a call.
- No cancel-order tool wired (the dashboard has `/api/voice-agent/cancel-order`, a guarded flag-only write — not connected here yet, since nothing writes to the dashboard at all in this phase).
- No `send-product-link` tool wired.
- No inbound-call handling (outbound-only, matching the pipecat-examples outbound pattern).
- PM2 reboot-survival is done (`pm2 save`), but SSL auto-renewal for the new subdomain depends on certbot's existing renewal timer picking it up automatically once issued — not separately verified.

## Gotchas

- **`.env` lives HERE (`/root/voice-agent/.env`), not in `zyvor-dashboard/.env.local`.** Diagnosed 2026-09-22: `/start` was returning nginx 502 / "PLIVO_PHONE_NUMBER not set" because the real Plivo credentials had been added to the *dashboard's* `.env.local` by mistake — this service's `load_dotenv()` only ever reads its own local `.env`, a completely different file/process, so it silently kept seeing blanks. Confirmed the 502 (vs. a clean 500) was almost certainly a timing artifact of `pm2 restart --update-env` being run repeatedly while debugging (each restart briefly drops the port, so a request landing in that window gets a real 502 from nginx) — not an nginx/WebSocket/SSL config problem; `https://voice.zyvor.fashion/health` and `/answer` both returned clean 200s throughout. Plivo auth and the phone number were never the problem either — verified directly against Plivo's own API (`GET /v1/Account/{auth_id}/` → 200 real account details; `GET /v1/Account/{auth_id}/Number/.../` → `voice_enabled: true`, `active: true`) before ever placing a call. **Verified fixed with one real controlled test call** (per explicit instruction — no spam calls): `/start` returned 200 with a real `call_uuid`, Plivo connected to `/ws`, OpenAI Realtime connected and held a full multi-turn Hindi conversation (~80s, several turns, TTFB 0.6–1.4s per turn) — logged end-to-end in `pm2 logs voice-agent` with zero errors.

## Phase 3 — wired into the dashboard (2026-09-24)

The dashboard's AI Calling module now places its calls through this service when
`VOICE_AGENT_PROVIDER=plivo` is set in `zyvor-dashboard/.env.local` (set to `sarvam` +
`pm2 restart dashboard --update-env` to roll back to Sarvam).

- **Auth.** `/start`, `/calls` and `/calls/{uuid}` require header `X-Agent-Secret` =
  `VOICE_AGENT_START_SECRET` (same value in both `.env` files). Before this they were open to
  the internet: anyone could dial any number through us, and `/calls` listed customer names
  and phones.
- **Trigger.** `zyvor-dashboard/lib/voiceAgent/triggerCall.ts` POSTs `/start` with the order
  variables plus `webhook_url` (the dashboard's `/api/voice-agent/plivo-webhook?secret=…`)
  and `metadata` `{order_id, call_attempt}`. The returned `call_uuid` (Plivo request_uuid) is
  the attempt id.
- **Outcome.** `end_call(outcome, summary)`: `confirmed` | `cancelled` | `wrong_person` |
  `unclear`. If the model never calls it, the call is reported as `unclear`.
- **Result.** Exactly one POST per call to `webhook_url`: answered calls report from `/ws`
  when the pipeline ends (status `connected`, with transcript); unanswered calls report from
  Plivo's hangup callback (`/hangup`) as `busy` / `no_answer` / `failed`, which the dashboard
  maps to `not_reachable`. An answered call with no report 90s after hangup is reported as
  `unclear`.
- **Dashboard handling** is shared with the Sarvam webhook (`lib/voiceAgent/callResult.ts`),
  so the confirm / cancel / retry rules are identical.

## NDR re-delivery calls (2026-09-24)

`/start` with `"mode": "ndr"` (plus `ndr_reason`, `courier`, `today`, `tomorrow`) runs a
different call: the courier couldn't deliver, Simran explains why in simple words, offers a
re-delivery to the same address and agrees a day/time. Prompt + tool in `ndr.py`.
`end_call(outcome, summary, preferred_date, preferred_time, address_note, alternate_phone)`,
outcome `reattempt` | `refused` | `unclear` | `wrong_person`; the details come back in the
result payload's `details`. The dashboard (NDR tab → AI Call / AI Call All,
`zyvor-dashboard/lib/voiceAgent/ndrCalling.ts`) posts the agreed slot on the shipment's
reattempt ticket.

**Dead-air safety net** (both call modes): if OpenAI's event stream ends mid-call, or nobody
speaks for 60s (`DEAD_AIR_SECS`), the call is ended and reported as `unclear` with a `note`.
Before this, a silent line (e.g. the customer put us on hold) waited for pipecat's 5-minute
pipeline idle timeout.
