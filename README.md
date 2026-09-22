# Zyvor Voice Agent — Plivo + OpenAI Realtime (Pipecat)

A separate Python service from the Next.js dashboard (`~/zyvor-dashboard`). Phase 1 goal: prove Plivo can dial a number and hand the live audio to OpenAI's Realtime API (model `gpt-realtime-2`, voice `marin`) for a natural Hindi conversation — no tools, no order data, no dashboard wiring yet. That comes in later phases, same staged approach the existing Sarvam-based voice agent (`zyvor-dashboard/lib/voiceAgent/`) used — this is a completely separate, independent system, not a replacement (yet).

Built from pipecat-ai's own maintained examples:
- Transport/server wiring: [`pipecat-examples/plivo-chatbot/outbound`](https://github.com/pipecat-ai/pipecat-examples/tree/main/plivo-chatbot/outbound)
- OpenAI Realtime service usage: [`pipecat/examples/update-settings/llm/llm-openai-realtime.py`](https://github.com/pipecat-ai/pipecat)

## What's here

- `bot.py` — the Pipecat pipeline: Plivo transport in/out, `OpenAIRealtimeLLMService` in the middle (handles STT+LLM+TTS+VAD in one). Phase-1 system prompt only.
- `server.py` — FastAPI server: `POST /start` (trigger a real outbound call), `GET /answer` (XML Plivo fetches on pickup), `GET /health`, and the `/ws` WebSocket that bridges Plivo's media stream into `bot.py`.
- `venv/` — Python 3.12 virtualenv (gitignored). Installed: `pipecat-ai[websocket,openai,runner]`, `fastapi`, `uvicorn[standard]`, `aiohttp`, `python-dotenv`, `loguru`. Deliberately **no** `silero` extra — that pulls in `torch` (large, and this box is memory-constrained, see `zyvor-dashboard/CLAUDE.md`'s own notes on that) and isn't needed: OpenAI Realtime does its own server-side VAD/turn-detection, so no local VAD analyzer is required.
- `.env` — real secrets (gitignored). `.env.example` — the template, committed.

## Env vars

Already set in `.env` on this box:
- `OPENAI_API_KEY` — reused from `zyvor-dashboard/.env.local`'s existing key (same OpenAI account already used elsewhere in Zyvor's stack). Swap it for a dedicated key/project if you'd rather keep Realtime API usage billed separately.
- `OPENAI_REALTIME_MODEL=gpt-realtime-2`
- `OPENAI_REALTIME_VOICE=marin`
- `PORT=7860`

**You need to fill in** (currently blank in `.env`):
- `PLIVO_AUTH_ID`
- `PLIVO_AUTH_TOKEN`
- `PLIVO_PHONE_NUMBER` — your Indian outbound number, e.g. `+91XXXXXXXXXX`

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

Once `.env` has real Plivo credentials and the public URL is live:

```bash
curl -X POST https://voice.zyvor.fashion/start \
  -H "Content-Type: application/json" \
  -d '{"phone_number": "+917080377454"}'
```

This calls Plivo's REST API to dial that number *from* `PLIVO_PHONE_NUMBER`. When you answer, Plivo fetches `/answer`, gets the stream XML, opens the `/ws` WebSocket, and `bot.py` starts talking — Simran (OpenAI Realtime, `gpt-realtime-2`, `marin` voice) should greet you in Hindi and have a short natural conversation.

**No outbound call needs the domain to resolve for you locally** — Plivo's own servers are what fetch `/answer` and connect to `/ws`, so this only needs to work from the public internet, which the nginx+SSL setup above provides.

## Verifying Phase 1 succeeded

1. Your phone (`+917080377454`) rings.
2. You answer.
3. Marin greets you in Hindi and holds a short natural conversation.

That proves Plivo↔OpenAI Realtime works end-to-end. **Nothing else is wired yet** — no order lookup, no tools, no dashboard integration, no cancel/confirm logic. That's explicitly deferred to a later phase, same as this task's own scope.

## What's NOT done yet (by design — later phases)

- No tools (order lookup, confirm/cancel, etc.)
- No dashboard UI/API integration
- No call logging/transcript storage (the existing Sarvam agent has `VoiceAgentLog` for this — a Plivo/OpenAI equivalent would come with the tools phase)
- No inbound-call handling (Phase 1 is outbound-only, matching the pipecat-examples outbound pattern)
- PM2 reboot-survival is done (`pm2 save`), but SSL auto-renewal for the new subdomain depends on certbot's existing renewal timer picking it up automatically once issued — not separately verified in this phase

## Gotchas

- **`.env` lives HERE (`/root/voice-agent/.env`), not in `zyvor-dashboard/.env.local`.** Diagnosed 2026-09-22: `/start` was returning nginx 502 / "PLIVO_PHONE_NUMBER not set" because the real Plivo credentials had been added to the *dashboard's* `.env.local` by mistake — this service's `load_dotenv()` only ever reads its own local `.env`, a completely different file/process, so it silently kept seeing blanks. Confirmed the 502 (vs. a clean 500) was almost certainly a timing artifact of `pm2 restart --update-env` being run repeatedly while debugging (each restart briefly drops the port, so a request landing in that window gets a real 502 from nginx) — not an nginx/WebSocket/SSL config problem; `https://voice.zyvor.fashion/health` and `/answer` both returned clean 200s throughout. Plivo auth and the phone number were never the problem either — verified directly against Plivo's own API (`GET /v1/Account/{auth_id}/` → 200 real account details; `GET /v1/Account/{auth_id}/Number/.../` → `voice_enabled: true`, `active: true`) before ever placing a call. **Verified fixed with one real controlled test call** (per explicit instruction — no spam calls): `/start` returned 200 with a real `call_uuid`, Plivo connected to `/ws`, OpenAI Realtime connected and held a full multi-turn Hindi conversation (~80s, several turns, TTFB 0.6–1.4s per turn) — logged end-to-end in `pm2 logs voice-agent` with zero errors.
