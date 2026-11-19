# Self-serve onboarding: Phase 0 audit and plan

Branch `feat/self-serve-onboarding`, written 2026-11-19. Status: **waiting for owner approval.**
Nothing outside this file has changed yet.

The plan covers the brief "self-serve signup, POC assignment, Setup mode and go-live" (7 phases).
Part 1 is what the code does today. Part 2 is the recommended design. Part 3 lists the decisions
the owner must make before Phase 1. Part 4 lists the risks.

---

## Part 1: audit of the code today

### 1.1 Where the store list is closed

The store list is closed at compile time, not only in `lib/stores.ts`:

- `lib/stores.ts`: `type StoreId = "towish" | "shukham" | "zyvor"`, `STORES`, `STORE_IDS`,
  `isStoreId()`, `getClientStore()`. 78 files import `StoreId`. `isStoreId()` / `STORES[...]` is
  used in 21 files, including client components (`select-store`, `Sidebar`, `settings`,
  `inventory`, `pnl`, `analytics`, `[store]/page.tsx`) that call it synchronously.
- `app/[store]/layout.tsx`: `generateStaticParams()` from `STORES` and `notFound()` for any slug
  not in `STORES`. A new store gets a 404 today.
- `lib/zyvorAuth.ts`: `type AuthBrand = "zyvor" | "towish"`, `isAuthBrand()`, `PER_USER_BRANDS`,
  `getSecret()` picks `ZYVOR_AUTH_SECRET` / `TOWISH_AUTH_SECRET` by name.
- `middleware.ts`: `BRAND_DISABLED_MODULES: Record<AuthBrand, …>` (Towish: `ai-calling`,
  `ai-agents`), the public-path list names `/zyvor-login` and `/towish-login`, the track hosts
  (`track.zyvor.fashion`, `track.towish.in`) and the logo files by name.
- `lib/db.ts` / `lib/dbPaths.ts`: three fixed `ResilientClient` globals, `if (brand === …)` picks
  one. Any other id falls through to `mainDb` (dev.db, Shukham's data). **This fall-through is
  the biggest risk for a new store: without a change, a new store reads and writes Shukham's
  database.**
- `lib/courierProvider.ts`: `Record<StoreId, string>`, all "Shipmozo".
- `Partial<Record<StoreId, …>>` brand facts: `lib/supportEmail/config.ts` (from name),
  `lib/supportEmail/draft.ts` (tracking host, policy), `lib/supportAgents/policy.ts` (storefront,
  policy pages, warranty override), `lib/whatsapp/templates.ts` (track URL).

### 1.2 Hard-coded brand checks (98 comparisons in 49 files)

Grouped by what they mean:

| Meaning | Where | Plan |
|---|---|---|
| Towish legacy unprefixed credentials (env `SHOPIFY_*`, `SHIPMOZO_*`, `META_ACCESS_TOKEN`, DB keys without prefix) | `lib/shopify.ts`, `lib/meta.ts`, `lib/costs.ts` (5), `lib/settingsServer.ts`, `app/api/shipmozo/client.ts`, `app/api/settings/route.ts`, `settings/public`, `shopify/install`, `shopify/callback`, `status`, `whatsapp/webhook/shopify`, `scripts/register-shopify-webhooks.mjs`, `[store]/settings/page.tsx` | **Leave.** It is a fallback only for the id `towish`. A new store never matches it. |
| Towish orders all count as confirmed | `[store]/shipping/page.tsx:577`, `confirmed-shipments/route.ts:69`, `IS_AUTO_CONFIRMED_SQL` | Move to a store flag `Setting("{store}:all_orders_confirmed")` only if the owner wants it; otherwise leave. |
| Zyvor-only features (AI calling, NDR AI calls, AI Agents, inventory alerts, my-account OTP, system users page, IG DMs, Agent Learning, X conversions, video gen, ChatGPT image backend) | `shipmozo/ndr/ai-call/*`, `comment-call-detail`, `product-quantity`, `inventory/*`, `[store]/inventory`, `my-account`, `system-users`, `support`, `meta/page.tsx:863`, `shipping/page.tsx:4197`, `Sidebar.tsx:319`, `lib/videoGen/route.ts`, `content-automation/api/*`, `lib/whatsapp/codReply.ts` | Phase 1 replaces the **page/nav** checks with per-store feature flags (`Setting("{store}:feature_<name>")`, seeded `true` for Zyvor). The heavy **engine** constants stay (next row). |
| Engines bound to Zyvor by a constant | `lib/voiceAgent/aiCalling.ts` and `orders.ts` (`VOICE_AGENT_BRAND = "zyvor"`), `lib/aiAgents/status.ts`, `lib/shopifyCollections.ts`, `app/api/track/route.ts`, `lib/videoGen/jobs.ts`, `lib/videoStudio/reels.ts`, `content-automation/api/video/*` (`getDb("zyvor")`) | **Leave in Phase 1-7.** Making the voice agent, AI calling and agents multi-store is its own project (prompts, phone numbers, Plivo/OpenAI billing per store). A new store simply doesn't get these modules (they go in its disabled-module set). |
| Shukham / Towish content themes | `content-automation/page.tsx`, `lib/content-automation/claude.ts` | Leave (theme presets for those brands). |
| Two sync paths only for zyvor/towish | `shipments/sync`, `sync-shopify`, `scripts/sync-zyvor.mjs`, `webparex-client.ts:24` (cookie `=== "towish" ? "towish" : "zyvor"`) | Generalise in Phase 7 so a new Shipmozo store can sync. `webparex-client.ts:24` is a latent bug: any third per-user brand would get Zyvor's webparex token. |
| Brand display names | `zyvor-auth/otp/request` (`"ToWish" : "Zyvor"`), `meta/page.tsx:218` (labels non-Towish ads "Shukham", known bug) | Read the name from the store registry. |
| Meta reads across brands | `meta/insights`, `platforms`, `creatives` (`[mainDb, getDb("zyvor")]` when no brand param) | Leave; read-only. |
| WhatsApp worker | `lib/whatsapp/process.ts:176` processes zyvor + towish only | Iterate LIVE stores (Phase 4). |

### 1.3 How databases are opened and migrated

- `getDb(brand)` returns one of three `ResilientClient` proxies (health check every 5 min, recycle
  every 4 h, WAL + `busy_timeout`, guarded transactions). Each client is a global created at import
  time. There is no factory for "a store I have not seen before".
- Schema: one `prisma/schema.prisma` (64 models). Every store DB carries every model; `brand`
  columns still exist on most tables. No migrations: `npm run db:push:all` runs `prisma db push`
  three times with `DATABASE_PATH` set (`prisma.config.ts` reads it).
- Scripts open the files directly with `brandDbPath()` and their own flock (`logs/zyvor-db.lock`,
  `logs/towish-db.lock`).

### 1.4 Auth today

**Shared password (Shukham, plus any store not in `AuthBrand`):** `/login` page posts to
`/api/auth/login`, which compares one password and sets cookie `towish_session` (`lib/auth.ts`
`COOKIE_NAME`), a JWT signed with `AUTH_SECRET`, 30 days. `middleware.ts` accepts any valid token
for any non-per-user store.

**Per-user (Zyvor, Towish):** `/zyvor-login` and `/towish-login` render `BrandLogin.tsx` and post
to `/api/zyvor-auth/login` (password) or `/otp/request` + `/otp/verify` with `brand` in the body.
Users are `ZyvorUser` rows in that brand's own DB (bcrypt cost 12). The session is a JWT
`{sub, role, brand}`, 7 days, cookie `<brand>_session`, secret `<BRAND>_AUTH_SECRET`.
`handleBrandRequest()` re-reads the user on every request, then checks modules
(`BRAND_DISABLED_MODULES`, admin bypass, `ADMIN_ONLY_MODULES`, `PAGE_MODULE_MAP`,
`API_RULES` fail-closed).

**Found during the audit:** the shared-password cookie and Towish's per-user cookie have the
**same name**, `towish_session` (different secrets). Logging into one overwrites the other, so a
person who uses both Shukham and Towish in one browser is logged out of one of them each time. A
unified login must not keep this. Recommendation: the shared-password cookie becomes
`shukham_session`, and the old name is accepted for 30 days.

Rate limiting: in-memory per process (`lib/zyvorAuth.ts`), plus the `RateLimitBucket` table in
mainDb for API rate limits.

### 1.5 Where credentials live

All resolved in the order env `{BRAND}_{SERVICE}_*`, then the Towish-only unprefixed env var, then
`Setting("{brand}:{service}_*")` in mainDb, stored **in plain text**:

- Shopify: `{BRAND}_SHOPIFY_STORE` / `_ACCESS_TOKEN`, `{brand}:shopify_access_token`,
  `{brand}:shopify_location_id`. OAuth install/callback exists (`/api/shopify/install`, `callback`).
- Shipmozo v1: `{BRAND}_SHIPMOZO_PUBLIC_KEY/PRIVATE_KEY`, `{brand}:shipmozo_public_key/private_key`,
  `{brand}:shipmozo_order_prefix` (in the store DB for Towish).
- Shipmozo panel (webparex): env `WEBPAREX_*` (Zyvor) / `TOWISH_WEBPAREX_*`, token cache files
  `prisma/webparex-token*.json`. **No Setting fallback**: env only.
- Meta: `{BRAND}_ADS_TOKEN`, `{brand}:meta_access_token`, `{brand}:meta_ad_account_id`.
- WhatsApp: `ZYVOR_WA_*` env, then the WhatsApp Settings tab (`lib/whatsapp/config.ts`).
- Voice: `~/voice-agent/.env` (Plivo, OpenAI) and `VOICE_AGENT_*` / `SARVAM_*` in `.env.local`.
  One phone number, one agent, Zyvor's.
- Support email: `ZYVOR_IMAP_*`, `ZYVOR_SMTP_*`, `ZYVOR_SMTP_RELAY_*`.

### 1.6 Every path that contacts customers or spends money

Grouped by the shared function they go through (the "chokepoint"). A guard at the chokepoint
covers routes, crons and in-process runners at once.

| Chokepoint | Callers |
|---|---|
| **Voice calls**: `triggerZyvorCall()` (`lib/voiceAgent/triggerCall.ts`), `triggerAiConfirmationCall()` (`aiCalling.ts`), `ndrCalling.ts` | `/api/ai-calling/orders/[orderName]/call`, `/api/ai-calling/call-all` (`aiCallAllRunner.ts`), `/api/ai-calling/auto`, `/api/internal/auto-calling` (`autoCalling.ts`), `/api/shipmozo/ndr/ai-call`, `/api/shipmozo/shipments/call`, `/api/shipmozo/ndr/call` |
| **Order cancel**: `cancelShipmentForBrand()` (`app/api/shipmozo/shipment-cancel.ts`), `smPost("/cancel-order")` | `/api/shipmozo/shipments/cancel`, `/api/shipmozo/cancel-order`, voice outcomes (`callResult.ts`, `callOutcome.ts`, `/api/voice-agent/cancel-order`) |
| **Courier booking (wallet spend)**: `smPost` v1 + webparex panel calls | `assign-courier`, `auto-assign-order`, `push-order`, `push-return-order`, `schedule-pickup`, `order-management/bulk-assign-courier`, `manifest`, `manifest-bulk`, `ndr/reattempt`, `ndr/rto`, `ndr/ticket` + `ticket/comment` (writes to the courier), `ndr/auto-reply/run`, `/api/internal/ndr-auto-reply-cron`, `/api/internal/ndr-auto-raise`, `/api/internal/ndr-ticket-followup`. Bigship: `/api/bigship/shipments` POST, `shipments/bulk` |
| **WhatsApp**: `sendTemplate()` (`lib/whatsapp/send.ts`), `sendCampaign()`, `processEvent()` / `processDueEvents()` | `/api/whatsapp/test-send`, `campaigns/send`, `/api/internal/wa-process`, inline sends from `webhook/shopify` and `webhook/fastrr`; template submit/delete (`metaTemplates.ts`) is not customer contact but changes the WA account |
| **Email to customers**: `sendEmail()` (`lib/email.ts`), `lib/supportEmail/reply.ts` | `/api/support/email/drafts/[draftId]/send`, auto-send in `/api/internal/support-email-sync`, inventory alert mail (`scripts/inventory-alert-zyvor.mjs`, staff only) |
| **Social (public replies, DMs, deletes)**: `lib/adComments/graph.ts`, `lib/igDm/graph.ts` | `/api/ad-comments/[id]/reply`, `delete`, `hide`, `/api/support/ig-dm/[id]/reply`, `/api/internal/comments-sync` (auto-reply, auto-delete), `/api/internal/ig-dm-sync` |
| **Paid AI (OpenAI / Google / ChatGPT worker)** | support agents, comment classifier, image inspector (OpenAI), Veo video (`lib/videoGen/`), content images, `/api/chat` |
| **Shopify writes** | `/api/shipmozo/shipments/cancel` with `cancelChannelOrder`, inventory `set`, content automation product create |

Read-only paths that stay allowed in SETUP: Shopify order import (`/api/refresh`,
`sync-shopify`), Meta reads (`/api/sync/meta`, `/api/meta/*`), courier status sync
(`shipments/sync`, `import-new`, `shipmozo-auto-sync`, cron Stage 1-5), rate calculator,
pincode serviceability, wallet balance, labels/invoices download.

### 1.7 Crons and workers

All 13 crontab jobs and both in-process runners are bound to a named brand (`sync-zyvor.mjs`
only accepts `zyvor`/`towish`, the `/api/internal/*` routes run Zyvor's engines, `processDueEvents`
reads zyvor + towish). **A new store is not touched by any cron today.** The guard still goes into
every runner that can iterate stores, so no future change can make a SETUP store reachable.

---

## Part 2: recommended design

### 2.1 Tenancy: keep one SQLite file per store (recommended, as the brief suggests)

Reasons: it matches the "brand DBs never cross-written" rule, needs no `storeId` audit of 64
models and hundreds of queries, and keeps the three live stores' data where it is. A shared DB
with `storeId` on every table would mean rewriting every query in the app; on SQLite with a
single writer it would also make one store's cron lock everyone. I do not recommend it.

Changes:

1. **New platform DB `prisma/platform.db`** with its own schema `prisma/platform.prisma` and its
   own generated client (`output = "../lib/generated/platform"`). Not dev.db: dev.db is Shukham's
   business DB, and platform data (all clients, POCs, encrypted credentials) should not sit in a
   brand DB. Models: `Store`, `StoreUserIndex` (email → storeId, for unified login), `PlatformUser`,
   `OnboardingStep`, `AuditLog`, `StoreCredential` (AES-256-GCM, key `PLATFORM_ENCRYPTION_KEY`),
   `AuthRateLimit`. `Setting` stays in mainDb for the three existing stores (no move).
2. **`getDb(store)` becomes a cached factory**: the three existing globals stay exactly as they
   are; any other id must be a row in `Store` and opens `prisma/stores/<id>.db` in a
   `ResilientClient` created once and cached on `globalThis`. An unknown id **throws** instead of
   falling through to mainDb. `brandDbPath()` mirrors it.
3. **Schema for new store DBs**: generate `prisma/store-schema.sql` with
   `prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script`, check it
   in, and apply it at signup with `@libsql/client` `executeMultiple()` inside the app. No Prisma
   CLI at runtime (it needs ~300 MB and several seconds on this 1 vCPU box). `db:push:all` is
   extended to regenerate the SQL file and push every `Store` DB, so new stores never lag behind.
4. **`lib/stores.ts`**: `StoreId` widens to `string` (branded type), with `LEGACY_STORE_IDS`
   (the 3 literals) kept for the code paths in 1.2 that stay hard-coded. `STORES` stays as the
   static fallback. Server code calls `getStore(id)` / `listStores()` (platform DB, 30 s cache).
   Client components get the store from a `StoreProvider` context filled by `app/[store]/layout.tsx`
   instead of calling `isStoreId()` themselves. `generateStaticParams` is removed (pages already
   render dynamically).

### 2.2 Auth

- New stores use the existing per-user system unchanged (`ZyvorUser` in the store's own DB, live
  module check in `handleBrandRequest`). `AuthBrand` becomes "any LIVE/SETUP store except
  shukham". Secrets: Zyvor and Towish keep theirs; new stores derive
  `HMAC-SHA256(PLATFORM_AUTH_SECRET, storeId)`. Cookie `<store>_session`. **No existing session
  changes**, so nobody is logged out.
- `/login` becomes the unified page: email + password, look up `StoreUserIndex`, verify against
  that store's `ZyvorUser`, set its cookie, redirect to `/<store>` (several stores:
  `/select-store`). The index is filled once for Zyvor's and Towish's existing users and then kept
  up to date by user create/delete (`/api/zyvor-users/*`).
- `/zyvor-login` and `/towish-login` redirect to `/login?store=…` (OTP login stays available
  there).
- Shukham's shared password moves to `/login?store=shukham` (a password-only form, same API).
  TODO for the owner: move Shukham to per-user login later.
- Signup, verify-email, forgot/reset: tokens in platform DB (hashed, 24 h / 1 h), rate limit per IP
  and per email in `AuthRateLimit` (survives restarts, unlike the in-memory limiter), same
  response whether or not the email exists. Google sign-in: leave out of this round (adds
  Auth.js and a Google OAuth app; ask the owner).
- Platform admins and POCs: `PlatformUser` in platform DB, cookie `platform_session`, secret
  `PLATFORM_AUTH_SECRET`, `/admin/login`. Never valid on a store route, and a store session is
  never valid on `/admin`.

### 2.3 SETUP guard (two layers)

1. **Middleware layer** (gives the UI its 403): a `LIVE_ONLY_API_RULES` list in
   `lib/zyvorAccess.ts` with every route of 1.6. `handleBrandRequest` returns
   `403 {code: "STORE_NOT_LIVE"}` for those when the store is not LIVE. Zero change inside the
   route files.
2. **Chokepoint layer** (covers crons, webhooks, in-process runners and any future route):
   `assertStoreLive(store, capability)` at the top of `triggerZyvorCall`,
   `triggerAiConfirmationCall`, the NDR call trigger, `cancelShipmentForBrand`, `smPost` for
   the write paths (the read paths `rate-calculator`, `pincode-serviceability`, track pass
   `{readOnly: true}`), the webparex write helpers, `sendTemplate`, `sendCampaign`,
   `processEvent`, the support reply sender, `graph.ts` reply/delete/hide/DM, Bigship create, and
   the agent runners. Stores in `LEGACY_STORE_IDS` short-circuit to LIVE without a DB read, so the
   three live stores keep their exact code path and timing.

`assertStoreLive` fails closed: if the platform DB cannot be read for a non-legacy store, the
action is refused (no silent success). PAUSED behaves like SETUP.

UI: amber "SETUP MODE" banner in the store layout; guarded buttons stay visible, disabled, with the
tooltip "Available after your store goes live". A `useStoreLive()` hook from the store context
drives it.

Tests: there is no test runner in the repo. I would add `vitest` (dev dependency only) with
route tests that call the middleware and the chokepoints with a SETUP store fixture DB and with a
LIVE one.

### 2.4 Provisioning (Phase 3)

One route `POST /api/signup`, steps in order, each idempotent by `signupId` (hash of email + brand
slug): `Store` row (status `NEW` until the DB exists, then `SETUP`) → create `prisma/stores/<id>.db`
and apply `store-schema.sql` → admin `ZyvorUser` + `StoreUserIndex` → POC by round-robin
(`PlatformUser` role `poc`, active, fewest-recent assignment; fallback platform admin) +
`AuditLog` → 9 `OnboardingStep` rows → emails. On failure before the emails: delete the DB file,
the `Store` row and the index row, then return the error. A failed email does not roll back; it
shows "Resend email" and is logged.

Slugs: lowercase brand name, `-2`, `-3` on collision, and a reserved list (`login`, `signup`,
`admin`, `api`, `select-store`, `track`, `towish-track`, `zyvor-login`, `towish-login`,
`content-automation`, `verify-email`, `forgot-password`, `reset-password`, `_next`, `icons`, plus the
three existing ids).

Mailer: `lib/mailer.ts` over the existing `lib/email.ts` transport. **DigitalOcean blocks SMTP
ports 25/465/587 here**, so it must use the HTTP API of Resend (`RESEND_API_KEY`) or the existing
relay on port 2525 (`ZYVOR_SMTP_RELAY_*`). In dev it logs the rendered mail. WhatsApp welcome:
only through a platform-level WA config, which does not exist yet (the WA feature is waiting on
new credentials); built behind `PLATFORM_WA_*` and off by default.

Booking webhook: `POST /api/webhooks/booking` for Cal.com (HMAC header) and Calendly (signature
header), only when `BOOKING_WEBHOOK_SECRET` is set; matches the store by invitee email.

### 2.5 Checklist (Phase 5) and admin console (Phase 6)

As specified in the brief. Built with the existing `app/components/ui/` components and the
`globals.css` tokens (the reskin of 2026-11-18 already uses graphite, brass `#c4953f`, `#dde0e5`
borders, Inter + Archivo). `/admin` sits outside `app/[store]` and is exempted in middleware
before the brand routing, the same way `/select-store` is.

"n/8" in the brief vs 9 steps: `go_live` is the result, not a precondition, so the progress bar
counts the 8 others. Which of the 8 Go live requires is a decision for the owner (Part 3, Q6).

### 2.6 Integrations in SETUP (Phase 7)

- Shopify: the existing OAuth install/callback, scoped to the new store, token saved encrypted in
  `StoreCredential`; pasted Admin API token as a fallback. On connect, run the existing order
  import (`/api/refresh`).
- Meta: the existing token + ad account id, saved in `StoreCredential` for new stores.
- Courier: Shipmozo v1 keys and panel login entered by the POC, encrypted in `StoreCredential`.
  The credential resolver gets one more step for non-legacy stores. `getCourierProvider(store)`
  reads `Store.courierProvider`; only `shipmozo` has a client, other values show "not supported
  yet" and block booking.
- New-store crons: a single generic `scripts/sync-store.mjs --store <id>` loop, driven from
  `Store` rows, with a lock per store. Shopify import and courier status sync run in SETUP; all
  writes stay behind the guard.

---

## Part 3: decisions the owner must make before Phase 1

1. **Tenancy**: one SQLite file per store plus a new `platform.db` (recommended), or put the
   platform tables in dev.db?
2. **Scope of a new store's modules.** Voice agent, AI calling, AI agents, support auto-send,
   social auto-reply, IG DMs and video are wired to Zyvor's phone number, OpenAI account, mailbox
   and Meta app. Recommendation: new stores get Today, P&L, Meta, Analytics, Diagnosis, Shipping,
   Inventory, Expenses, Settings, System Users, Prompt; the rest stays Zyvor-only until a separate
   project. OK?
3. **Who pays for AI on client stores** (OpenAI calls for support drafts, voice minutes, Veo)? Until
   decided, client stores get no paid-AI features.
4. **Unified `/login` and Shukham**: move Shukham's shared password form to `/login?store=shukham`
   and rename its cookie to `shukham_session` (fixes the clash with Towish's cookie). OK?
5. **Mail provider**: Resend (needs a verified sending domain and an API key) or the existing
   2525 relay (which one, from which address)?
6. **Go-live required steps**: all 8, or skip `connect_meta` and `invite_team`?
7. **POCs**: who are the first POC and the platform admin (email, booking link)?
8. **Public signup on this box.** Signup is open to the internet on a 1 vCPU / 2 GB droplet that
   also runs five other apps and live calls. Each store adds a SQLite file, a DB connection and its
   own sync cron. Add a captcha (Cloudflare Turnstile, free) to signup? And a cap on stores in
   SETUP (e.g. 20) until the box is upgraded?
9. **Google sign-in**: skip in this round?
10. **Deploy**: build and test on the branch, merge to `main` and deploy only after your review
    (the standing rule pushes `main` after each change; for this branch I would push the branch
    after each phase and not touch `main` or the live process until you approve).

---

## Part 4: risks

- `getDb()` fall-through to mainDb (1.3) must be closed **before** any new store row can exist.
  This is the first change in Phase 1.
- Widening `StoreId` touches 78 files at the type level. Behaviour does not change, but the
  build must pass with `tsc --noEmit` at each step. Done in small commits.
- Middleware does a platform DB read per request for non-legacy stores (cached 30 s). Legacy
  stores skip it.
- Prisma with two generated clients (main + platform) adds build time and RAM. The build already
  needs ~1.5 GB of the 2 GB box; run it in the foreground with no call run in progress.
- The guard list must be kept complete. Every new money or contact route must be added to
  `LIVE_ONLY_API_RULES` and must go through a guarded chokepoint. A CLAUDE.md rule will say so.
