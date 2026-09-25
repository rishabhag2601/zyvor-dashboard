# CLAUDE.md — Zyvor/Towish/Shukham Dashboard

Durable project context. Kept lean: current facts and rules only. History lives in `docs/` (see "Detail docs" below). Keep this file under ~40k chars. For deep architecture detail see `ZYVOR_BLUEPRINT.md` (2026-08-26 audit, OCI host — infra sections are stale, code/schema sections still reliable).

## Architecture

- Next.js 16 / React 19 / Prisma 7, single deployment serving three brands (Towish, Shukham, Zyvor) distinguished only by `active_store` cookie + `/[store]/...` URL segment (`middleware.ts`).
- Two physical SQLite DBs via `@libsql/client`/Prisma adapter:
  - `prisma/dev.db` ("mainDb") — Towish + Shukham data, plus the shared `Setting` table used by **all three brands** (including Zyvor's brand-prefixed keys).
  - `prisma/zyvor.db` — Zyvor's own Orders/Shipments/WalletTransaction/etc, fully isolated file.
  - `lib/db.ts`'s `getDb(brand)` is the sole chokepoint for picking the right DB.
- No real Prisma migrations — schema reached via `prisma db push`. Only one migration file exists (`20260601_init`).
- Credential resolution pattern, repeated everywhere (`app/api/settings/route.ts`, `lib/meta.ts`, `app/api/shipmozo/client.ts`): `{BRAND}_{SERVICE}_*` env var → Towish-only legacy unprefixed env var → `{brand}:{service}_*` row in `Setting` (mainDb, even for Zyvor).

## Conventions

- **No silent failures.** Don't swallow errors into a default that looks like success — surfaced failures are cheaper than a wrong number in a P&L or shipping status.
- **`WalletTransaction` = passbook = single source of truth** for money-movement/RTO state. E.g. RTO detection is by `"Order RTO amount Deducted"` `WalletTransaction` row, **not** `Shipment.status` (superseded design).
- **Brand-separated DBs never cross-written.** `zyvor.db` and `dev.db` (Towish/Shukham) stay isolated; a script/route touching one must never write brand data into the other. Shared `Setting` table is the sole intentional exception (brand-prefixed keys, mainDb only).
- **Verify, then commit + push, after each feature — mandatory, every time, no exceptions.** Standing workflow after ANY successful verified fix/feature: (1) append a dated entry to `docs/CHANGELOG.md` (and update the current-state summary here only if a fact/rule changed), (2) `git add` changed files, (3) commit with clear message, (4) `git push origin main`, (5) verify the push actually landed (`git fetch` + compare `origin/main` to local `HEAD`, don't trust exit code alone). If push ever fails, surface it immediately — never leave work committed-but-unpushed or uncommitted.
- **Git auth fixed 2026-09-14 — push now unattended, no excuse to skip it.** `credential.helper store` + saved token + username-embedded remote URL (`https://rishabhag2601@github.com/...`). Previously (same day, earlier) push failed with a stale `GIT_ASKPASS` env var pointing at a dead VS Code IPC socket (leftover from a disconnected Remote session) — that's resolved now; don't reintroduce it by unsetting/overriding `GIT_ASKPASS` per-push, just run `git push` directly.

## Infra (current — DigitalOcean, migrated from OCI 2026-09)

- Host: DigitalOcean droplet (previous OCI instance was disabled by the provider; this is a fresh box, not a resize of the old one).
- **All 4 domains live with SSL as of 2026-09-13** (Let's Encrypt/certbot, all expire 2026-12-12, auto-renew scheduled): `tech.zyvor.fashion` and `app.towish.in` both proxy to `localhost:3000` and serve the **full dashboard** (redirect to `/select-store`, same nginx vhost shape). `track.zyvor.fashion` and `track.towish.in` proxy to the same `localhost:3000` but are **customer-facing tracking pages, not the dashboard** — `middleware.ts` rewrites their root path (`/`) to `/track` (Zyvor) / `/towish-track` (Towish) by `Host` header (`middleware.ts:149-164`), so the nginx vhost itself is identical boilerplate to the dashboard domains; all the brand routing happens in the app. Each vhost: `/etc/nginx/sites-available/<domain>`, `proxy_set_header Host $host` is what makes the host-based rewrite work — don't drop it when copying the vhost template.
- Process manager: PM2, process name `dashboard`, fork mode. Set up to **survive reboots** 2026-09-13: `pm2 startup` (wrote/enabled `/etc/systemd/system/pm2-root.service`, `systemctl is-enabled` → `enabled`) + `pm2 save` (process list in `/root/.pm2/dump.pm2`). Verified with a real kill+resurrect cycle (not just checking `enabled`), see `docs/CHANGELOG.md`.
- Node: v22.23.2 (blueprint's OCI audit had v20.20.2 — bumped on this box).
- Swap: 4GB swapfile configured (`/swapfile`).
- Crontab: **installed** 2026-09-13 (`crontab -l` for exact lines) — 6 jobs: `sync-zyvor.mjs` **`*/2min` (bumped from `*/5min` 2026-09-16, see below)**, `ndr-auto-reply-cron.mjs` */5min, `ad-comments-sync-zyvor.mjs` */15min, `meta-sync-zyvor.mjs` */30min, `inventory-alert-zyvor.mjs` hourly (`:00`), `sync-zyvor-return-status.mjs` daily 3:17am. All `/usr/bin/node`, `cd /root/zyvor-dashboard` first (so relative `.env.local`/log paths resolve), logs to `logs/<script>.log`. Every job that writes `zyvor.db` (all but `ndr-auto-reply-cron.mjs`, which posts to the app's internal API instead) shares one non-blocking flock (`logs/zyvor-db.lock`) — skips and logs "lock held" rather than queuing or crashing if another zyvor.db cron is still running.
- **`sync-zyvor.mjs` cron bumped `*/5min` → `*/2min`, 2026-09-16 — verified safe first, not just changed.** Checked ~40 historical run durations from `logs/sync-zyvor.log` before touching the schedule: typical run 4-13s, worst observed 41.5s (a passbook-sync-cadence tick) — nowhere near the 120s interval. The non-blocking `flock -n` (skip run, log "lock held", never queue) was ALREADY in place, so overlap was never actually possible regardless of duration — condition (1) was already satisfied by existing infra, no code change needed. Shopify rate limit: this app's Shopify sync is GraphQL cost-based throttling (Admin API 2024-01), not the REST 2-4 req/sec bucket — live-confirmed headroom `maximumAvailable: 2000, restoreRate: 100/sec`; Stage 1 typically does exactly ONE `orders(first:250)` page per run (order counts observed 73-100, always under 250), so cost per run is a small fraction of the bucket with 100 more points arriving every second regardless. The other heavy stages (Stage 4 shipment-status polling, Stage 5 passbook) already self-throttle independent of how often the outer script runs — Stage 4 only polls shipments whose own `nextPollDueAt` has arrived, Stage 5 has its own "cadence" skip (`"skipped":"cadence"` in most log lines) — so a 2x-more-frequent outer tick does NOT mean 2x more actual work in those stages. Went with the FULL sync at `*/2min` rather than splitting off a lightweight new-order-only cadence, since the evidence showed no need for a split. Verified live post-change: two real ticks landed exactly 2 minutes apart (`13:20:03`, `13:22:02`), zero new "lock held" skips (last skip was `13:00:01`, before the change — an old one-off `ETIMEDOUT` recovery, unrelated).
- DB state on this box: `dev.db` (Towish/Shukham) fresh/empty. `zyvor.db` already has real backfilled data (orders, shipments, tracking events) from a manual backfill run post-migration — not from cron (cron isn't set up).

## UI design system (redesign 2026-09-25)

- Tokens live in `app/globals.css` `:root` (navy brand, accent `#4a54e1`, gold `#c9a24a`, text `#101a33` / `#4a5670` / `#8a94aa`, borders `#e6e9f1` / `#d6dbe6`). Pages still style inline, but with these exact hex values. Keep using them; don't reintroduce the old palette (`#4f46e5`, `#1e293b`, `#52607a`, `#94a0b8`, `#e7e9ef`).
- A **design layer** at the bottom of `globals.css` upgrades inline-styled cards, primary/secondary buttons, inputs and tables by matching the rendered `rgb()` style strings, scoped to `.main-content`. Changing a palette hex means updating those `rgb()` selectors too.
- Fonts: Inter (`--font-sans`, tabular numbers) for UI, Plus Jakarta Sans (`--font-display`) for headings and KPI numbers.
- Shared components: `app/components/StatTile.tsx` (all KPI tiles), `DateRangePicker.tsx` (segmented control).
- Charts: dataviz palette — revenue = `#2a78d6` (series 1), ad spend = `#eb6834` (series 2), single-series lines use series 1. Status colours stay reserved for state. One y-axis per chart, and use `ComposedChart` when mixing bars and lines (a `Line` inside a `BarChart` is never drawn).
- Login, select-store and the public tracking pages keep their own designs (outside `.main-content`, not in the palette codemod).

## Detail docs — read before working in these areas

CLAUDE.md holds only current facts and rules. The full history lives in these files, moved there verbatim on 2026-09-25:

- `docs/voice-agent.md`: Sarvam stack, platform bugs, wrong-amount incidents, call-start variables (`cod_amount`, `item_category`). Read it before touching `lib/voiceAgent/`, `app/api/voice-agent/`, or `~/voice-agent` wiring.
- `docs/ai-calling.md`: AI Calling module design, the 4 build phases, RTO-risk partial confirm, unified confirmation logic. Read it before touching `lib/voiceAgent/aiCalling*.ts`, `app/api/ai-calling/`, `app/[store]/ai-calling/`, or the AI signals in Shipping.
- `docs/gotchas.md`: full investigations behind each Gotcha below.
- `docs/CHANGELOG.md`: every dated change since the migration. Search it when you need to know why something is the way it is.
- `docs/voice-agent-api.md`: request/response schemas for the voice-agent endpoints.

## Voice Agent — current state (full notes: `docs/voice-agent.md`)

- **Live provider since 2026-09-24: our own Plivo + OpenAI Realtime agent** (`~/voice-agent/`, own local git repo with no remote, PM2 process `voice-agent`, port 7860, public at `voice.zyvor.fashion`; see its `README.md`). `VOICE_AGENT_PROVIDER=plivo` in `.env.local` routes `triggerZyvorCall()` (`lib/voiceAgent/triggerCall.ts`) there. **Rollback:** set `VOICE_AGENT_PROVIDER=sarvam`, then `pm2 restart dashboard --update-env`. The Sarvam code is untouched and still works.
- Results: `/api/voice-agent/plivo-webhook` (`?secret=` = `VOICE_AGENT_WEBHOOK_SECRET`) and `sarvam-webhook` (`?secret=` = `SARVAM_WEBHOOK_SECRET`) both go through `lib/voiceAgent/callResult.ts`'s `recordCallResult()`. Code that reads call results back filters on `CALL_RESULT_ENDPOINTS` (`lib/voiceAgent/callResultEndpoints.ts`). Add any new provider's endpoint name there.
- The dashboard authenticates to the agent with header `X-Agent-Secret` = `VOICE_AGENT_START_SECRET` (same value in both `.env` files). The agent's `/start` and `/calls` return 401 without it.
- **Any "cancelled" result must pass `transcriptConfirmsCancel()` (`lib/voiceAgent/cancelCheck.ts`) before a real cancel fires.** A separate text model reads the transcript. Anything other than a clear YES is recorded as `unclear` and flagged in `OrderComment`. This was added after the #3441 wrong-cancel incident. Never bypass it.
- **The checks also get the customer's side transcribed in one pass after the call.** The voice agent sends it as `customer_audio_transcript` (recorded by `CustomerAudioRecorder`, transcribed in `server.py`). `transcriptForChecks()` (`lib/voiceAgent/checkTranscript.ts`) appends it for the confirm/cancel/NDR checks only; the stored transcript is unchanged. The in-call transcript is too garbled to rely on alone (#3457 "confirm kar do" came out as "maate farak gado").
- **Any "confirmed" result must pass `transcriptConfirmsConfirm()` (`lib/voiceAgent/confirmCheck.ts`)** in `recordCallResult()`. No clear yes to the confirm question is recorded as `unclear`, so the order stays in the queue and is called again. Added after #3454 (customer said "नहीं") was confirmed. Garbled live transcripts cause some false NOs (about 1 in 30), which cost an extra call.
- **An NDR "reattempt" must pass `checkReattempt()` (`lib/voiceAgent/reattemptCheck.ts`)** before anything is posted to the courier ticket. The check asks three things: did the customer agree, and did the CUSTOMER name or accept the recorded day and time. No agreement means the call is recorded as `unclear`. A day or time mismatch means nothing is posted and the NDR row shows amber "Agreed — confirm day/time".
- **Concurrency:** the agent allows `MAX_CONCURRENT_CALLS` live calls (code default 5; set to **1** in `~/voice-agent/.env` since 2026-09-25 because the Tier 1 OpenAI rate limit was hit even at 2). Beyond that, `/start` returns 429, which maps to `reason: "agent_busy"`, and the bulk loops wait and retry. NDR Call All uses `NDR_CALL_ALL_CONCURRENCY` (`app/[store]/shipping/page.tsx`). Raise both together.
- **OpenAI realtime rate limit is 40,000 tokens/minute for the org.** Every reply re-sends the whole conversation (about 4-8k tokens), so Call All bursts hit it (34 failed replies on 24-25 Sep). The agent now retries a rate-limited reply up to 4 times (`_handle_evt_response_done` in `~/voice-agent/bot.py`). The real fix is a higher OpenAI usage tier, or fewer calls at once (`MAX_CONCURRENT_CALLS`).
- **Voice-agent tuning knobs (`~/voice-agent/.env`, no code change):** `OPENAI_TURN_DETECTION` (`server` = fixed-silence VAD, default since 2026-09-25; `semantic` = OpenAI semantic VAD), `OPENAI_VAD_SILENCE_MS` (600), `OPENAI_SEMANTIC_EAGERNESS`, `OPENAI_REALTIME_VOICE` (`marin`), `OPENAI_REALTIME_SPEED` (0.95), `OPENAI_REALTIME_REASONING` (`low`; `minimal` made instruction following visibly worse). Tool-call preambles ("commentary" items) are muted in code, and `end_call`'s result asks for the whole closing line.
- **Telegram recording feed** (`~/voice-agent/telegram_feed.py`): every answered call's recording goes to a Telegram chat with order id, COD/NDR, result and summary. Configured by `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` in `~/voice-agent/.env` (off when unset). `calls.db` `telegram_sent_at` records what was posted.
- **If calls go silent, check OpenAI billing first.** The account ran out of credits once (2026-09-24). The agent now ends the call on fatal OpenAI errors.
- `delivery_state` is sent to the Plivo agent **only**. Sarvam returns 422 for any agent variable that is not declared in its console, so every new call-start variable must be registered there before deploy (see `cod_amount`/`item_category` history).
- Sarvam tool endpoints (`order-lookup`, `product-search`, `send-product-link`, `cancel-order`, `call-outcome`) need header `X-Sarvam-Secret` = `SARVAM_TOOL_SECRET`. That secret is still pending rotation (it was exposed in chat). The whole `api/voice-agent` prefix is excluded from `middleware.ts`'s session gate, so the secrets are the only barrier.
- `VoiceAgentLog` is the append-only audit trail for every endpoint and trigger (`requestJson`/`responseJson`/`transcript`/`interactionId`). NDR calls log as `ndr-trigger-call`/`ndr-call-webhook`, deliberately NOT in `CALL_RESULT_ENDPOINTS`.
- All responses are speakable (`lib/voiceAgent/format.ts`). `send-product-link` only queues a `VoiceAgentPendingShare` row for staff to send by hand (by design).
- NDR AI calls (`lib/voiceAgent/ndrCalling.ts`, `~/voice-agent/ndr.py`) always use the Plivo agent. Only an incomplete/incorrect-address reason (`isAddressIssue()`) gets the address read-back, and that address is fetched live from Shipmozo v1 because `Shipment.consigneeAddressLine1/2` is never populated. For any other reason the agent never states the courier's reason or the amount.
- Language rule: open in Hindi, then switch only when the customer struggles or speaks another language. Ticket comments are always in English.

## AI Calling Module (Zyvor-only) — current state (full notes: `docs/ai-calling.md`)

- Admin-only RBAC module `ai-calling` plus a separate kill switch `Setting("zyvor:ai_calling_enabled")` (mainDb). `triggerAiConfirmationCall()` checks the kill switch before any provider contact.
- Separate from the manual 2-slot `OrderCall` system. The two never share counters. A webhook routes to `applyAiCallOutcome()` only when `AiCallOrder.lastAttemptId` matches the `attempt_id`. Otherwise it goes to the legacy `OrderCall` path.
- **Uncapped since 2026-09-22.** No daily cap and no attempt limit. `unclear`/`not_reachable` only increment `attempts`. `callsToday`/`dateBucket`/`dailyCapOverride` are unused columns. Historical `exhausted` rows still display correctly.
- Outcomes: `confirmed` is written directly. `cancelled` fires the real guarded `cancelShipmentForBrand(..., cancelChannelOrder: true)` (only after the transcript check above). `wrong_person` is terminal and flag-only, never a cancel. A confirm from a risky customer (another order of theirs, matched by phone, is RTO/undelivered/in transit) becomes `confirmed_partial`: 1st Call shows confirmed at render time only, never as an `OrderCall` row, because call1 alone would ship it. Staff resolve it with 2nd Call.
- **Mirror rule:** the Shipping client render overrides (`app/[store]/shipping/page.tsx`) and the server SQL (`EFFECTIVE_CALL1_SQL`/`EFFECTIVE_CALL2_SQL`/`IS_AI_*_SQL` in `app/api/shipmozo/shipments/route.ts`) must change together.
- Known gap: the RTO-risk check reads `Shipment.status`, not the passbook.
- Never test cancel paths on real orders. Use disposable fixtures with a non-cancellable shipment status, then delete every fixture row.

## Gotchas (full write-ups: `docs/gotchas.md`)

- **Print Labels / Pick List:** webparex `PICKUP_PENDING` filters by order date. `floorDateFrom()` (`app/api/shipmozo/webparex-client.ts`) keeps `dateFrom` at a 31-day floor or earlier, so older still-pending orders are not dropped.
- **`Shipment.codAmount`** is mapped on every sync path: v1 `collectable_amount` (cron Stage 3, `order-detail`, `import-new`) and panel `cod_amount`/`order_amount` (`shipments/sync`, via `codAmountFromRow()`). A new sync path must map it too.
- **New orders:** only cron Stage 3 or the "Fetch New Orders" button (`/api/shipmozo/shipments/import-new`, then `/sync`) creates a `Shipment` row. "Sync Shopify" and "Sync Shimozo" do not.
- **Order phone:** two independent Shopify fetch paths exist (cron Stage 1 and `lib/shopify.ts`'s `fetchShopifyOrders()` for `/api/refresh`). Both use `order.phone || customer.phone || shippingAddress.phone`. Keep them in sync.
- **`call-outcome` auto-cancel** fires only on attempt 2 with `cancelled`, and only when call 1's raw logged outcome was `not_reachable`.
- **Shopify line-item titles are immutable snapshots.** Fix cost mismatches on the matching side (`lib/costs.ts`'s `normalizeTitle()`, which folds `&`/`and`, case, entities and whitespace), not by refreshing products.
- **Meta:** the ad account ID has no UI field. Upsert `Setting("{brand}:meta_ad_account_id")` in **mainDb**. The token env var is `{BRAND}_ADS_TOKEN`. `meta-sync-zyvor.mjs` reads `Setting` from mainDb. If `Setting("zyvor:meta_access_token")` is ever filled, verify it is the current token first (see `lib/adComments/graph.ts:11-18`).
- **SQLite:** every `zyvor.db` cron sets WAL + `busy_timeout=5000` and shares the flock `logs/zyvor-db.lock`. `lib/db.ts`'s `ResilientClient` awaits `applyPragmasWithRetry()` before every query. Don't reintroduce fire-and-forget pragmas.
- **`getActiveBrand()` silently defaults to `"towish"`** when the `active_store` cookie is missing.
- **`Pincode` table is empty on this box.** The Shipments tooltip falls back to `consigneeCity`/`consigneeState`. `report/route.ts` groups cities as "Unknown" until someone re-seeds the table with `scripts/import-pincodes.mjs <csv>`.
- **Build:** after `db:push:all`, run `npx prisma generate`. Capture the `npm run build` exit code explicitly, never through a `| tail` pipe. On memory pressure, run the build in the foreground.

## Changelog

Moved to `docs/CHANGELOG.md`. Append a new dated entry there after every verified change, not here.
