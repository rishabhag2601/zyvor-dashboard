# CLAUDE.md — Zyvor/Towish/Shukham Dashboard

Durable project context. Kept up to date after every successful build/verified change (see Changelog). For deep architecture detail see `ZYVOR_BLUEPRINT.md` (2026-08-26 audit, OCI host — infra sections are stale, code/schema sections still reliable).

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
- **Verify, then commit + push, after each feature.** Run/confirm the change actually works (script output, build, manual check) before committing. Don't commit unverified changes.
- **Update this file after every successful build/verified change** — append a Changelog entry (see below), then commit CLAUDE.md alongside the feature commit.

## Infra (current — DigitalOcean, migrated from OCI 2026-09)

- Host: DigitalOcean droplet (previous OCI instance was disabled by the provider; this is a fresh box, not a resize of the old one).
- Primary domain: **tech.zyvor.fashion** — only domain with SSL (Let's Encrypt/certbot) and an nginx site enabled (`/etc/nginx/sites-enabled/tech.zyvor.fashion`, proxies to `localhost:3000`). Towish/Shukham domains (`app.towish.in` etc, per old blueprint) have **no nginx vhost on this box at all** yet.
- Process manager: PM2, process name `dashboard`, fork mode.
- Node: v22.23.2 (blueprint's OCI audit had v20.20.2 — bumped on this box).
- Swap: 4GB swapfile configured (`/swapfile`).
- Crontab: **installed** 2026-09-13 (`crontab -l` for exact lines) — 6 jobs: `sync-zyvor.mjs` */5min, `ndr-auto-reply-cron.mjs` */5min, `ad-comments-sync-zyvor.mjs` */15min, `meta-sync-zyvor.mjs` */30min, `inventory-alert-zyvor.mjs` hourly (`:00`), `sync-zyvor-return-status.mjs` daily 3:17am. All `/usr/bin/node`, `cd /root/zyvor-dashboard` first (so relative `.env.local`/log paths resolve), logs to `logs/<script>.log`. Every job that writes `zyvor.db` (all but `ndr-auto-reply-cron.mjs`, which posts to the app's internal API instead) shares one non-blocking flock (`logs/zyvor-db.lock`) — skips and logs "lock held" rather than queuing or crashing if another zyvor.db cron is still running.
- DB state on this box: `dev.db` (Towish/Shukham) fresh/empty. `zyvor.db` already has real backfilled data (orders, shipments, tracking events) from a manual backfill run post-migration — not from cron (cron isn't set up).

## Gotchas

- **Meta ad account ID has no UI field.** Settings page (`app/[store]/settings/page.tsx`) shows `{BRAND}_META_AD_ACCOUNT_ID=…` as static read-only text, not an input — only the token has a "Save Token" box. To set it, upsert `Setting` row `{brand}:meta_ad_account_id` directly in **mainDb** (`prisma/dev.db`), e.g. `zyvor:meta_ad_account_id`. Confirmed working 2026-09-13 (see Changelog).
- **`meta-sync-zyvor.mjs` reads mainDb, not zyvor.db**, for its `Setting` lookups (`zyvor:meta_access_token`, `zyvor:meta_ad_account_id`) — easy to update the wrong DB file by habit.
- **Token env-var naming mismatch, unresolved:** `meta-sync-zyvor.mjs` uses `ZYVOR_ADS_TOKEN` (env override, wins over the Setting row). `lib/meta.ts`'s `isMetaConfigured()`/`/api/status` instead check `ZYVOR_META_ACCESS_TOKEN`. Result: the sync script works fine off `ZYVOR_ADS_TOKEN`, but the Settings page "connected" checkmark for Meta can still show disconnected. Not yet fixed.
- **SQLITE_BUSY cron collision — fixed 2026-09-13.** Old OCI box had `sync-zyvor.mjs` (5 min) and `meta-sync-zyvor.mjs` (30 min) writing `zyvor.db` with separate `flock` files that didn't prevent cross-script collision — caused 1,008 confirmed `SQLITE_BUSY` crashes. On this box: every `zyvor.db`-writing cron script already sets WAL + `busy_timeout=5000` per-connection (`sync-zyvor.mjs`, `ad-comments-sync-zyvor.mjs`, `meta-sync-zyvor.mjs`, `inventory-alert-zyvor.mjs`; `sync-zyvor-return-status.mjs` was missing this — added it, since it uses its own raw `PrismaClient` and bypasses `lib/db.ts`'s pragma setup) **plus** all 5 now share one non-blocking flock (`logs/zyvor-db.lock`) at the crontab level, so overlapping runs skip cleanly instead of racing. Verified: manual flock test confirmed a second concurrent attempt is correctly refused, and all 6 cron jobs ran clean with the real crontab command lines.
- **`getActiveBrand()` silently defaults to `"towish"`** when the `active_store` cookie is missing — any cron/curl hitting `/api/*` without the cookie operates on Towish data with no error. Relevant when wiring up cron jobs on this new box.

## Changelog

- **2026-09-13**: Server migration OCI → DigitalOcean. Confirmed `tech.zyvor.fashion` SSL/nginx live, PM2 `dashboard` running, crontab empty, Node v22.23.2, 4GB swap. `zyvor.db` already backfilled (2041 orders) via manual `scripts/backfill-zyvor.mjs` run (uncommitted at time of writing). Marked `ZYVOR_BLUEPRINT.md`'s infra sections stale.
- **2026-09-13**: Fixed Zyvor Meta Ads sync — set `Setting("zyvor:meta_ad_account_id")` = `27654168654168216` in mainDb (`prisma/dev.db`); no UI field exists for this yet. Re-ran `scripts/meta-sync-zyvor.mjs`: 91 days synced, 1181 ad-health rows, 405 platform-insight rows, 0 failures. Token resolved via existing `ZYVOR_ADS_TOKEN` env var (no Setting change needed for token).
- **2026-09-13**: Committed `scripts/backfill-zyvor.mjs` (updated) and `scripts/backfill-zyvor-shipmozo-status.mjs` (new) — real post-migration recovery code that repopulated `zyvor.db`. Added `.agents/` and `skills-lock.json` (caveman tooling, not dashboard code) to `.gitignore` instead of committing. Working tree confirmed clean.
- **2026-09-13**: Installed the 6-job Zyvor crontab (see Infra above) and fixed the SQLITE_BUSY cron collision (see Gotchas above) — added missing WAL/busy_timeout pragmas to `sync-zyvor-return-status.mjs`, added a shared non-blocking flock across all `zyvor.db`-writing jobs. Verified each job runs clean with real data flow: `sync-zyvor` (135 orders, 25 passbook rows), `ndr-auto-reply-cron` (26 checked, 1 replied, 0 errors), `meta-sync-zyvor` (19 ad-health rows, 0 failed), `inventory-alert-zyvor` (clean exit), `sync-zyvor-return-status` (470 shipments updated, 0 failed). `ad-comments-sync-zyvor` self-skips (Meta permission pending approval — expected, unrelated to cron setup). Surfaced a real functional gap while verifying: `inventory-alert-zyvor.mjs`'s Meta-balance alert fails with "Meta not configured" — `lib/meta.ts` checks env `ZYVOR_META_ACCESS_TOKEN`, but the actual token env var is `ZYVOR_ADS_TOKEN` (same mismatch noted above for the Settings page badge). Not fixed yet.
