# Handoff — how to work on this project (for a new Claude Code session/account)

Written 2026-10-19, when the owner moved to a different Claude Code account. The earlier
account kept some context in its private memory (`~/.claude/projects/.../memory/`), which a
new account may not see. Everything worth keeping from that memory is copied here, and the raw memory files are kept
verbatim in `docs/claude-memory/` (snapshot of 2026-10-19; some facts there are older than
`CLAUDE.md`, which wins on any conflict).

**Read order for a new session:**
1. `CLAUDE.md` (repo root): current architecture, infra, rules, gotchas. Always loaded.
2. This file: who the owner is, how they want work done, open items.
3. The detail doc for the area you touch (`docs/voice-agent.md`, `docs/ai-calling.md`,
   `docs/gotchas.md`, `docs/zyvor-agent-policy.md`, `docs/voice-agent-api.md`).
4. `docs/CHANGELOG.md`: search it for why something is the way it is (newest at the bottom).
5. `ZYVOR_BLUEPRINT.md`: deep code/schema audit from 2026-08-26. Its infra sections describe the
   old OCI host and are stale. Its code and schema sections are still mostly right.

## The owner

- Solo developer and business owner of three D2C fashion brands: **Zyvor** (main focus now),
  **Towish** and **Shukham**. Git author `rishabhag2601`. Knows the business deeply (COD, RTO,
  NDR, Shopify, Meta Ads, Shipmozo); explain infra and deployment details more carefully.
- Writes short messages, often in Hinglish. Expects things to be checked against live data, not
  guessed. Reports problems like "dashboard is not opening", so verify the live site after deploys.
- Money is tight. Every paid API call matters (see "Costs" below).

## Standing rules from the owner (follow every time)

1. **Verify, then document, commit and push after every change.** Append a dated entry to
   `docs/CHANGELOG.md`. Update `CLAUDE.md` only if a current fact or rule changed (keep it under
   ~40k chars; long write-ups go in `docs/`). Then `git add`, commit, `git push origin main`, and
   confirm with `git fetch` that `origin/main` equals local `HEAD`. Push auth is already stored on
   the box; do not touch `GIT_ASKPASS`.
2. **Deploy gate.** Never restart unless the build passed:
   `npm run build && pm2 restart dashboard --update-env` (never `;`). Check the build exit code
   directly, not through `| tail`. Restart *right after* a good build: a new `.next` under the old
   server breaks pages (owner saw "dashboard is not opening" on 2026-09-28 after a 15-min wait).
   If an AI Call All / NDR call run or a scheduled-calling slot is in progress, wait **before**
   building, not after. A `next/font/google` fetch error is transient: retry the build.
   Never `pkill -f <pattern>` in a command whose own text contains that pattern (it kills its
   own shell).
3. **No new paid Anthropic API features without asking.** Owner has a Claude Max plan and will
   not pay for API credits on top (rejected the Video Studio storyboard planner on 2026-10-14:
   "we have max plan for claude... why invest another money"). Before building anything with AI,
   say which steps bill Anthropic / OpenAI / Google and which are free. Never wire a
   subscription login (claude.ai or ChatGPT browser automation) in as a hidden workaround without
   the owner agreeing (the ChatGPT image worker exists because the owner chose it).
4. **Voice agent model stays `gpt-realtime-2`** (owner's choice for quality, ~₹7 per answered
   call). Do not switch to `gpt-realtime-mini` without asking. Keep prompt simulations minimal and
   on a cheap model; say the rough cost before a test batch. Live test calls only to the owner's
   own test order (#3413) and only when asked. Never test cancel paths on real orders.
5. **No silent failures** (see `CLAUDE.md` Conventions). Surface errors; never default to a
   number or status that looks like success.
6. **Brand DBs are never cross-written.** `zyvor.db`, `towish.db`, `dev.db` stay separate.
7. Don't loosen safety checks (cancel/confirm/refusal transcript checks, support verifier,
   comment auto-reply limits) or widen auto-send scopes without the owner.

## Where things live (quick map)

- App: `/root/zyvor-dashboard` (Next.js 16, PM2 process `dashboard`, port 3000). GitHub remote,
  branch `main`.
- Voice agent: `~/voice-agent` (Python, PM2 `voice-agent`, port 7860, `voice.zyvor.fashion`).
  It is its own git repo (local branch `main`), pushed to the **`voice-agent` branch of the same
  GitHub repo** `rishabhag2601/zyvor-dashboard` since 2026-10-19. After committing there, run
  `git push origin main:voice-agent` and check `git ls-remote --heads origin`.
- Secrets: `.env.local` (dashboard), `~/voice-agent/.env`, `/root/secrets/` (Veo key). Never
  print them.
- Crontab: `crontab -l`. Logs: `logs/*.log` and `~/.pm2/logs`.
- Server: one DigitalOcean droplet, 1 vCPU / 2GB RAM, shared with other apps. Builds need ~1.5GB;
  run them in the foreground.
- Paid accounts the AI calling depends on: **Plivo** (telephony, prepaid, auto-recharge OFF as of
  2026-10-19) and **OpenAI** (prepaid, small top-ups). When either runs out, calls fail.

## Older tech-debt notes (from the 2026-08-26 blueprint; re-check before acting)

- `getActiveBrand()` silently falls back to `"towish"` without the `active_store` cookie.
  Any curl/cron to `/api/*` without the cookie works on Towish data.
- Meta Ads page (`app/[store]/meta/page.tsx` ~L217, ~L667) still labels any non-Towish ad
  "Shukham" and shows a "Towish · Shukham" subtitle, so Zyvor rows are mislabeled.
- `lib/metaAdvisor.ts` reads `mainDb` only, by design, so it never sees Zyvor ads.
- Content Automation decides "is Zyvor included" differently on different surfaces; check each.
- No composite index on `ShipmentTrackingEvent`; Shipments/NDR/Print-Labels tabs load full
  unpaginated lists into the browser; two separate webparex rate limiters (app vs cron).
- Probably dead code: `lib/productPrices.ts`, `ProductCost.transactionFee`,
  `RTO_RETURN_SHIPPING_COST`, `/api/bank`.
- Fixed since then: the zyvor.db cron collision (shared `logs/zyvor-db.lock`, WAL, busy_timeout).

## Open items as of 2026-10-19

- **Self-serve onboarding is on branch `feat/self-serve-onboarding`, not merged or deployed (2026-11-19).** Waiting for the owner's review. Before deploy: set `PLATFORM_AUTH_SECRET`, `PLATFORM_ENCRYPTION_KEY`, `PLATFORM_ADMIN_EMAIL`, a mailer (`RESEND_API_KEY` or `MAILER_SMTP_*`), `PUBLIC_APP_URL`; run `npm run db:push:platform`; add the `store-sync-cron.mjs` crontab line. Open owner questions in the final report of that work (POC identities, mail provider, courier sync for signup stores).

- **All AI agents are OFF since 2026-11-13 (owner).** Voice agent stopped in PM2, AI/scheduled calling, NDR auto-raise/follow-up, support auto-send and comment auto-hide/delete switched off, `ndr-auto-reply-cron.mjs` commented out. Undo steps in the 2026-11-13 `docs/CHANGELOG.md` entry. Don't turn any back on without the owner.
- **Plivo ran out of balance on 2026-10-19.** The 11:00 IST scheduled-calling slot dialled 5 COD
  + 6 NDR orders, and later new COD orders, and every dial failed with
  `Plivo API error (402): "Insufficient balance"` (visible only in `VoiceAgentLog`). The owner topped
  up ($25 balance confirmed via the Plivo API at ~13:45 IST). Failed dials did not use up an
  order's 6 scheduled calls, so the 17:00 slot retries them. **Check after 17:00 IST that calls
  connected:** `VoiceAgentLog` rows for `trigger-call` / `plivo-webhook`, and
  `AiCallOrder.lastAutoSlot = '2026-10-19@17'`.
- **Gap found, not fixed yet (offered to the owner, no answer yet):** a Plivo 402 is not alerted
  anywhere. `logs/auto-calling.log` still says `"action":"started","errors":[]`, and the
  Telegram alert in `~/voice-agent/openai_status.py` covers OpenAI only. Proposed fix: on a Plivo
  402, stop dialling (like `agent_unavailable`) and send one Telegram alert.
- Suggest to the owner: turn on Plivo auto-recharge.
- `SARVAM_TOOL_SECRET` is still pending rotation (it was exposed in chat; see `CLAUDE.md`).
- Meta token `ZYVOR_ADS_TOKEN` still lacks the comment scopes, so Social Comments do not sync.

- **WhatsApp (2026-11-11):** code done, waiting on the owner's new WhatsApp number (old token
  blocked by Meta). Remaining steps are in `docs/WHATSAPP_FEATURE.md` "Go-live checklist (Zyvor)",
  including registering the Shopify webhooks and the Fastrr webhook. After the first real Fastrr
  carts arrive, read `WaWebhookLog` (zyvor.db) and check the parser picked up phone, name, items and link.

## Useful checks

- Scheduled calling today: `grep "$(date +%F)" logs/auto-calling.log`. Slots are 11:00, 17:00,
  19:00, 21:00 IST (05:30, 11:30, 13:30, 15:30 UTC); windows and limits are in
  `lib/voiceAgent/autoCalling.ts`. The run summary lives only in memory (AI Calling / AI Agents
  page); per-dial results are in `VoiceAgentLog` (zyvor.db).
- `sqlite3` is not installed. Query a DB with Node and the repo's libsql client:
  `import { createClient } from "/root/zyvor-dashboard/node_modules/@libsql/client/lib-esm/node.js"`
  then `createClient({ url: "file:/root/zyvor-dashboard/prisma/zyvor.db" })`. `VoiceAgentLog.createdAt`
  is ISO text (UTC).
- Plivo balance: GET `https://api.plivo.com/v1/Account/$PLIVO_AUTH_ID/` with basic auth from
  `~/voice-agent/.env` (`cash_credits`).
- Voice agent health and OpenAI status: see `docs/voice-agent.md`. ChatGPT image worker:
  `curl 127.0.0.1:8088/health`.
