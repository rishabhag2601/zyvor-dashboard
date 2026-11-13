# Zyvor Dashboard — Technical Blueprint

> **STALE INFRA NOTICE (2026-09-13):** server migrated OCI → DigitalOcean. Every live-infra claim below (host path `/home/gkguest/Towish-dashboard`, PM2 uptime/restarts, `app.towish.in` nginx/domain, crontab contents, Node v20.20.2) describes the **old OCI box** and is no longer current. Current infra lives in `CLAUDE.md` at repo root — check there first. Claims sourced from the codebase itself (schema, route logic, business rules) below are still reliable.

Audited directly from the codebase at `/home/gkguest/Towish-dashboard` on 2026-08-26 by walking routes, components, DB schema, sync scripts, env config, cron/systemd, and live DB row counts. Every claim is cited `file:line`. Where a claim is inferred rather than read verbatim, it's marked **(inferred)**.

Scope: the **Zyvor** brand (`zyvor.fashion`) inside a shared multi-brand codebase (`towish`, `shukham`, `zyvor`). Shared infrastructure is called out explicitly; brand-specific gaps/exclusions for Zyvor are flagged wherever found.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Module Inventory](#2-module-inventory)
3. [Shipping Module — Full Depth](#3-shipping-module--full-depth)
4. [Data Sources & External Services](#4-data-sources--external-services)
5. [Database Schema](#5-database-schema)
6. [Sync & Background Jobs](#6-sync--background-jobs)
7. [Key Business Logic & Derived Data](#7-key-business-logic--derived-data)
8. [Auth & Security](#8-auth--security)
9. [Known Fragilities & Tech Debt](#9-known-fragilities--tech-debt)
10. [Scaling & Optimization Opportunities](#10-scaling--optimization-opportunities)

---

## 1. Architecture Overview

### 1.1 Stack

| Layer | Detail | Source |
|---|---|---|
| Framework | Next.js **16.2.6**, App Router, React **19.2.4** | `package.json` |
| ORM | Prisma **7.8.0** + `@prisma/adapter-libsql` (libSQL driver, SQLite-compatible file DB) | `package.json`, `lib/db.ts` |
| DB engine | SQLite via `@libsql/client` — two physical files, not two logical schemas | `lib/db.ts:138-171` |
| AI SDKs | `@anthropic-ai/sdk` (Claude), `openai` (GPT / `gpt-image-1`) | `package.json` |
| Auth | `jose` (JWT, HS256) | `lib/auth.ts` |
| Excel export | `exceljs` | `package.json`, `app/api/shipmozo/pick-list.ts` |
| PDF | `pdf-lib` (label cropping/scaling) | `package.json`, `app/api/shipmozo/print-labels.ts` |
| Charts | `recharts` | `app/[store]/pnl/page.tsx`, `app/[store]/shipping/page.tsx` |
| Browser automation | `playwright` (devDependency, host-only) | `package.json` |
| Node runtime | v20.20.2 (confirmed via `pm2 show dashboard`) | live `pm2` inspection |

### 1.2 Two physical databases

`lib/db.ts:144-171` wires up **two independent `PrismaClient` instances**, each wrapped in a `ResilientClient` self-healing proxy (§9):

- `mainDb` → `prisma/dev.db` (or `$DATABASE_PATH`) — Towish + Shukham business data, plus brand-agnostic tables (`Setting`, `MetaAdvisorMessage`).
- `zyvorDb` (internal name; exported via `getDb("zyvor")`) → `prisma/zyvor.db` (or `$ZYVOR_DATABASE_PATH`) — **all** Zyvor business data, hard-isolated in its own file (`lib/db.ts:167-171`, `prisma/split-zyvor-db.js`).

`getDb(brand: StoreId)` (`lib/db.ts:169-171`) is the single chokepoint every route uses to pick the right client. `Setting` (API keys, per-brand config) always lives in `mainDb` regardless of active brand — see `lib/settingsServer.ts` and the `{brand}:key` prefixing convention (§7, §8).

Both `PrismaClient`s share one Node process (PM2 runs the app in **fork mode**, not cluster — confirmed live, `pm2 show dashboard` → `exec mode: fork_mode`), so in-process caches/queues (webparex rate limiter, shipments union-find cache) are effectively single-instance and correct without cross-process coordination — but see §9 for the cron-vs-app write contention this does **not** protect against.

### 1.3 Schema management: no real migrations

Only one migration exists: `prisma/migrations/20260601_init/migration.sql` (24 lines). The live schema (verified by direct SQLite introspection — `prisma/zyvor.db` tables match `schema.prisma` model-for-model, 29 tables) was reached via `prisma db push` (see `package.json:9`, `entrypoint.sh:5`, `scripts/systemd/towish-dashboard.service:11` — `ExecStartPre=/usr/bin/npx prisma db push`). Every schema change since 2026-06-01 was pushed directly, not migrated — **no migration history, no rollback path** (§9).

### 1.4 Deployment — PM2 is live; Docker path exists but is unused

Two deployment mechanisms exist in the repo; only one is actually running:

| Mechanism | Files | Live? |
|---|---|---|
| **PM2 (fork mode)** | no ecosystem file found; process named `dashboard`, `script: npm start`, cwd `/home/gkguest/Towish-dashboard` | **Yes** — confirmed via `pm2 list`/`pm2 show dashboard`, uptime 9h, 176 restarts, port implied 3000 (see nginx below) |
| Docker (`docker-compose.yml`, `Dockerfile`, `deploy.sh`) | builds a 3-stage Alpine image, `entrypoint.sh` runs `prisma db push` then `npm start`, binds host `3000:3000` | **No** — `sudo docker ps` requires a password in this session (not run interactively); no container evidence found |
| systemd unit (`scripts/systemd/towish-dashboard.service`) | `WorkingDirectory=/home/ubuntu/Towish-dashboard` (note: different user/path than the live `gkguest` box) | **No** — `systemctl status towish-dashboard.service` → "could not be found"; stale artifact from an earlier host/user, superseded by PM2 |

**Reverse proxy**: nginx terminates TLS (Let's Encrypt/certbot) for `app.towish.in` and proxies to `http://localhost:3000` (`/etc/nginx/sites-available/app.towish.in`). Zyvor is served from the same app instance/port as Towish/Shukham — there is **one dashboard deployment for all three brands**, distinguished only by the `active_store` cookie and `/[store]/...` URL segment.

**Restart/deploy flow (inferred from files present, no explicit CI)**: `git pull` → `npm run build` → PM2 restart, or `entrypoint.sh`'s `npx prisma db push && npm start` if run fresh. No CI pipeline file found in the repo.

### 1.5 Directory structure

```
app/
  [store]/                 ← dynamic brand segment: /towish, /shukham, /zyvor
    layout.tsx              404s on invalid store (app/[store]/layout.tsx:27)
    page.tsx                "Today" dashboard
    pnl/page.tsx             P&L
    meta/page.tsx             Meta Ads
    shipping/page.tsx          Shipping (4212 lines, 11 tabs — see §3)
    expenses/page.tsx
    whatsapp/page.tsx
    content-automation/page.tsx   legacy, towish/shukham-only UI (§2.7)
    automation-shopify/page.tsx   AI content wizard, zyvor IS supported here (§2.11)
    prompt/page.tsx
    settings/page.tsx
  api/                      ← all backend routes, NOT under [store] — brand resolved
                              server-side from the active_store cookie via getActiveBrand()
    auth/, shopify/, meta/, shipmozo/ (59 files, §3/§4), whatsapp/, expenses/,
    bank/, product-costs/, product-prices/, prompt/, settings/, store/, status/,
    ingest/ (legacy towish-only), refresh/, chat/, sync/, bigship/ (legacy)
  content-automation/       ← top-level (NOT [store]-scoped) API-only routes;
                              zyvor-aware for analyze/generate, excluded from push/collections
  components/               Sidebar.tsx, DateRangePicker.tsx, ChatBot.tsx (shared, brand-aware via cookie)
  login/, select-store/     pre-auth pages
lib/                        server-side business logic, DB clients, per-brand config resolution
  stores.ts                 brand registry (client-safe, no secrets)
  activeStore.ts            cookie → brand resolver (server-only)
  db.ts                     dual-DB Prisma client + self-healing wrapper
  costs.ts, dailyMetric.ts, productPrices.ts, settingsServer.ts   P&L engine
  shopify.ts, meta.ts, metaAdvisor.ts                              external API clients
  whatsapp/                 WhatsApp engagement engine (9 files)
  content-automation/       AI content generation clients (Claude/OpenAI/workers)
prisma/                     schema.prisma, dev.db, zyvor.db, webparex-token.json (shared token cache)
scripts/                    cron jobs, backfills, browser-automation workers (30+ .mjs files)
```

### 1.6 Routing & brand scoping mechanism

`middleware.ts` (`middleware.ts:16-60`) is the traffic cop:

1. `/login`, `/select-store`, `/api/store` are always public.
2. Everything else requires a valid session JWT cookie (`towish_session`, `lib/auth.ts:5`) — no valid token → redirect to `/select-store` (no store cookie yet) or `/login` (store already chosen).
3. Once authenticated, if the URL's first segment is a valid `StoreId` (`towish|shukham|zyvor`), the `active_store` cookie is synced to match the URL (`middleware.ts:41-44`) — **the URL is the source of truth**, the cookie is a convenience for `/api/*` routes (which have no `[store]` segment of their own and must read the cookie via `getActiveBrand()`).
4. `/api/*` and the content-automation API pass through untouched (`middleware.ts:47`) — brand resolution happens *inside* each route via `getActiveBrand()` (`lib/activeStore.ts:8-11`), which reads the same cookie and **defaults to `"towish"`** if absent/invalid (this default matters for cron/curl callers with no cookie — see §9).
5. Legacy un-prefixed paths (`/pnl`, `/meta`, etc.) redirect into the active store's namespace (`middleware.ts:51-59`) — a carryover from the pre-multi-brand single-store era.

**Practical effect for Zyvor**: every page under `app/[store]/...` and every `app/api/...` route is reachable at `/zyvor/...`, with `getDb("zyvor")` and Zyvor-prefixed env/Setting credential resolution kicking in automatically once the cookie says `zyvor`. No route hard-blocks Zyvor except where explicitly coded (Content Automation legacy UI, Meta Ads Advisor narrative, Shopify push/collections in content-automation — see §2).

---

## 2. Module Inventory

Sidebar nav order (`app/components/Sidebar.tsx:7-99`): **Today, P&L, Meta Ads, Shipping, Expenses, Content, WhatsApp, Prompt, Settings** — all unconditional links, none hidden per-brand (confirmed: `hasMetaAds` flag exists on `StoreInfo` but is never read in any conditional anywhere in the repo — `lib/stores.ts:17,28,37,46` are its only 4 assignment sites plus 1 comment reference in `lib/metaAdvisor.ts:3`).

### 2.1 Today — `app/[store]/page.tsx` (501 lines)

Fully brand-scoped, identical behavior across brands.

- Parallel fetch on load: `/api/shopify/orders`, `/api/meta/insights`, `/api/product-costs`, `/api/settings` (`page.tsx:149-154`).
- **Widgets**: 5 KPI cards (Orders/Units, Revenue ex-GST, Meta Spend, Real CPP, Gross Profit); date-ranged orders table; "This Month at a Glance" band (7 metrics incl. Real ROAS, Net Profit Est.); "Meta Today" mini-panel (spend today, daily budget, budget remaining, 30d Real CPP, target ROAS); 7-day Revenue-vs-Ad-Spend chart; Recent Orders (last 10).
- **"Sync Live Data"** button → `POST /api/refresh` → triggers Shopify order sync + Meta sync in one call (`app/api/refresh/route.ts`).
- Cost engine per-store via `lib/costs.ts` (shared with P&L, §7).
- Zyvor caveat: Meta widgets render zero/empty if Zyvor's `DailyMetric` rows for that range have no `metaSpend` — no error, just blank, since there's no `hasMetaAds` gate.

### 2.2 P&L — `app/[store]/pnl/page.tsx` (1043 lines)

Full formula breakdown in §7.1. Line items: Revenue (Gross/Discounts/Reversals/Net/GST/Total Sales) → COGS (Product/Transport/Packaging) → Shimozo Wallet Deduction → Contribution Margin → Transaction Fees/Refunds → RTO Deductions (Packaging/Revenue Reversal/Product Cost Received) → Advertising (Meta Spend + prorated GoKwik-Engage) → Rental/AI Models (deducted) → Personal Fixed Costs (shown, **not** deducted) → **Net Profit**.

### 2.3 Meta Ads — `app/[store]/meta/page.tsx`

**Reachable and functional for Zyvor at the data layer; UI copy is stale/mislabeled.**

- No route guard — `/zyvor/meta` renders fully despite `hasMetaAds: false` on the Zyvor `StoreInfo` entry (that flag is decorative only, see above).
- Data fetches (`/api/meta/insights`, `/platforms`, `/creatives`, `/advisor`) are correctly brand-scoped via cookie → would show real Zyvor data once synced.
- **Real, working, brand-differentiated sync exists**: Towish/Shukham sync via Claude MCP (`scripts/meta-sync.mjs`); Zyvor syncs via a **separate direct-Graph-API script** (`scripts/meta-sync-zyvor.mjs`) because Zyvor's real ad account isn't MCP-eligible yet — `app/api/sync/meta/route.ts` branches `if (brand === "zyvor")` to run the Zyvor-specific script.
- Credentials: no `ZYVOR_META_*` env vars exist (confirmed against `.env.local` var-name list) — Zyvor's Meta token/account id live purely as `Setting` rows `zyvor:meta_access_token` / `zyvor:meta_ad_account_id`, settable from the Settings page's Meta Ads connection card.
- **Bug**: the page hardcodes `"Towish · Shukham"` as its subtitle and its ad-brand badge logic is a binary `ad.brand === "towish" ? "Towish" : "Shukham"` — a Zyvor row would render mislabeled as "Shukham".
- **AI Advisor narrative structurally excludes Zyvor**: `lib/metaAdvisor.ts` queries `mainDb` only (by design, comment at line 3: "Zyvor has no Meta Ads yet") — Zyvor's `MetaAdHealth` rows live in `zyvor.db`, so the Claude-generated summary/positives/negatives/actions thread can never include Zyvor ads regardless of how much real spend data exists there.

### 2.4 Shipping — `app/[store]/shipping/page.tsx`

The largest module — full tab-by-tab breakdown in **§3**.

### 2.5 Expenses — `app/[store]/expenses/page.tsx` + `app/api/expenses/*`, `app/api/bank/route.ts`

Fully brand-scoped, functional, currently empty for Zyvor (live inspection: 0 `Expense`/`BankEntry` rows).

- Manual ledger: date/category (15 fixed categories, `lib/constants.ts:44-59`)/amount/payment method (4 options, `lib/constants.ts:64-69`)/notes/recurring+frequency.
- Period summary, top-8-category bar chart, week-grouped list, always-visible Recurring Expenses section.
- `GET/POST /api/expenses` brand-filtered via `getActiveBrand()`; `DELETE/PATCH /api/expenses/[id]` filter by `id` only (no brand clause — safe in practice only because Zyvor has its own physical DB file).
- `/api/bank`: orphaned feature — raw `BankEntry` ledger with no computed running balance and **no frontend page consuming it** (dead code, zero references outside its own route file).

### 2.6 WhatsApp Engagement Engine — `app/[store]/whatsapp/page.tsx` + `lib/whatsapp/*` + `app/api/whatsapp/*`

**Architecturally brand-ready; zero rows exist for Zyvor in any `Wa*` table — never configured or used.**

- 7 inline tabs: Overview, Automations (9 triggers), Templates, Logs, Settings, Campaigns, Contacts.
- 9 lifecycle triggers (`lib/whatsapp/types.ts:5-15`): `order_confirmed, cod_confirmation, order_paid, order_cancelled, order_shipped, out_for_delivery, order_delivered, order_rto, abandoned_cart`.
- Delivery queue: `WaEvent` table, most sends fire inline immediately (`delayMinutes===0`); only delayed/abandoned-cart sends rely on the queue, drained by `scripts/wa-worker.mjs` — **confirmed NOT in the live crontab**, so delayed sends never fire for any brand without a manual run.
- Real transport: Meta WhatsApp Cloud API, per-brand env vars `{BRAND}_WA_{PHONE_ID|TOKEN|WABA_ID|APP_SECRET}` → `Setting` fallback → `MockSender` (Test Mode) if unconfigured.
- **Live check: only `SHUKHAM_WA_*` env vars exist.** No `ZYVOR_WA_*` vars, no `zyvor:wa_*` Setting rows → Zyvor runs in Mock mode only, and its `Wa*` tables are entirely empty (not even auto-seeded defaults triggered yet).
- Webhooks: Meta (delivery status + inbound opt-out), Shopify (order/fulfillment lifecycle → automation triggers, abandoned-cart enqueue).

### 2.7 Content Automation — TWO separate surfaces, split support

- **`app/[store]/content-automation/page.tsx`** (legacy, brand-locked UI): `type Brand = "towish" | "shukham"` **explicitly excludes Zyvor** (comment: "this legacy page has no zyvor support") — page is inert for a Zyvor session.
- **`app/content-automation/` (top-level, API-only, no page.tsx)**: `api/analyze` and `api/generate-images-stream` **are** Zyvor-aware (`BRANDS` includes `"zyvor"`; Zyvor gets its own analysis path + single-thread sequential ChatGPT generation mode). But `api/push-shopify` and `api/collections` are **hard-excluded** (`BRANDS = ["towish","shukham"]` only).
- **lib/content-automation/**: `themes.ts` has `ZYVOR_THEMES`/`ZYVOR_CATEGORIES`/`ZYVOR_THREAD_CONTINUATION`; `claude.ts` has a dedicated `ZYVOR_SYSTEM_PROMPT` (9-scene, category-specific shot blueprints) vs the generic 6-scene prompt for other brands; `shopify.ts`'s push config has **no zyvor branch** (moot, since callers already gate it out).
- **Net verdict**: the backend supports Zyvor's analyze/generate steps, but there is **no UI that can drive the full pipeline for Zyvor** — the legacy `[store]` page excludes it, and Shopify push/collections are excluded even at the API layer. The one place Zyvor IS fully supported end-to-end is the separate wizard below.

### 2.8 Automation-Shopify — `app/[store]/automation-shopify/page.tsx`

A 6-step AI product-content wizard (Brand&Upload → Analysis → Generated Content → Generated Images → Push to Shopify → Post to Instagram). `type Brand = "towish"|"shukham"|"zyvor"` **includes a full Zyvor entry** (site, color, 6 collections, Zyvor-only gender/category/theme pickers). This is the actual working Zyvor content pipeline, calling the same top-level `/content-automation/api/*` routes as §2.7.

### 2.9 Prompt — `app/[store]/prompt/page.tsx` + `app/api/prompt/route.ts`

Not brand-scoped at all. A prompt-engineering assistant (pick target model Claude/Gemini/ChatGPT, describe a goal, optionally attach a reference image) — Claude (`claude-sonnet-4-6`) always writes the prompt regardless of target model, via 3 hardcoded persona strings. No `brand` parameter anywhere in the route.

### 2.10 Settings — `app/[store]/settings/page.tsx` + `app/api/settings/route.ts` + `app/api/store/route.ts`

Fully brand-scoped, Zyvor is a first-class citizen. Sections: Product Costs (live Shopify catalog + editable cost fields), Advertising Extras, Rental, AI Models, Fixed Costs–Personal (excluded from Net Profit, shown separately), Targets & Thresholds, and **API Connections** (Shopify OAuth link, Meta Ads token paste field, Shipmozo key fields + order-ID prefix). A code comment (`app/api/settings/route.ts` per audit) confirms Meta token was made brand-scoped specifically *because* "Zyvor's Meta ads run under a separate Business Manager" — direct confirmation this was a deliberate, not accidental, design choice.

### 2.11 AI Chat Agent — `app/api/chat/{route.ts,router.ts,tools.ts}`

**Deterministic keyword/regex routing, not model tool-calling** — `router.ts:1-7` states this explicitly. `routeMessage()` (`router.ts:57-100`) regex-matches intent (list/status/remittance/timeline) and identifiers (`#1234`, AWB, Shipmozo order id patterns), calls the matching `tools.ts` function directly, and only then hands the model pre-fetched plain-text data to phrase into a reply.

- `CHAT_TOOLS` (`tools.ts:20-76`) defines an Anthropic-style `input_schema` array but it is **dead code** — never passed to any `messages.create()` call.
- Two backends: default `CLAUDE_CHAT_BACKEND=web` drives `scripts/claude-worker.mjs` (Playwright over a logged-in claude.ai session, no API cost); `=api` mode uses the real Anthropic Messages API (`claude-haiku-4-5-20251001`). Neither passes a `tools` array.
- 5 read-only tools (`tools.ts`): `getOrder`, `getLiveShipmentStatus` (live Shipmozo call), `getRemittanceStatus`, `searchOrders`, `getOrderTimeline` (live Shipmozo call) — all brand-scoped via `getDb(brand)`.
- Zyvor uses this fully — gets the generic DB-driven system prompt (Towish gets a hardcoded cost-structure prompt instead).

### 2.12 Shopify Integration routes

`app/api/shopify/{install,callback,orders,sales-analytics}/route.ts` — standard OAuth authorize-code flow, brand carried in the `state` param. Zyvor has its own full static credential set (`ZYVOR_SHOPIFY_ACCESS_TOKEN/CLIENT_ID/CLIENT_SECRET/STORE`) — `lib/shopify.ts`'s `resolveToken()` prefers minting a fresh token via the `client_credentials` grant over the stored static token (confirms prior "custom-app client_credentials auth" onboarding). `/api/shopify/orders`'s legacy mock-seed fallback is gated `brand === "towish"` only — Zyvor never gets fake seed data.

---

## 3. Shipping Module — Full Depth

`app/[store]/shipping/page.tsx` — **4212 lines, single client component**, 11 tabs, no code-splitting per tab (`TABS` array, line 450). All 59 files under `app/api/shipmozo/` back this page (§4 has the full endpoint tables).

**Page shell**: `TABS = ["Shipments","Confirmed Shipment","Create Order","Rate & Serviceability","Warehouses","RTO","COD Remittance","NDR","Print Labels","Report","Out For Delivery"]` (line 450). Tab state is plain `useState`, not URL-synced — refresh loses the active tab. A shared `DateRangePicker` (default `30d`) feeds `dateFrom`/`dateTo` into `DATE_RANGE_TABS` (line 468): NDR, Out For Delivery, Print Labels, COD Remittance, RTO, and (opt-in only) Shipments. Report has its own independent date picker (default `month`).

### 3.1 Shipments (default tab)

- **Data source**: `GET /api/shipmozo/shipments` on mount only, no polling — pulls the *entire* shipment set into client memory (~1,089+ rows, per in-code comment).
- **Columns** (17): Order, Customer, Mobile, Status_tag, COD Confirmed, 1st Call, 2nd Call, Comments, Type, Shipmozo ID, AWB, Courier, Status, Cost, Est. Delivery, Synced, Actions.
- **Filters**: global substring search across 6 fields; per-column filter row (free-text on Order/Customer/Mobile/Shipmozo ID/AWB; multi-select on Status_tag/Type/Courier/Status/COD Confirmed/1st Call/2nd Call); opt-in order-date checkbox (off by default, unlike every other date-range tab).
- **Actions**: **Fetch Orders** (`POST /api/shipmozo/fetch-orders`, imports new Shopify orders); **Sync Statuses** (`POST /api/shipmozo/shipments/sync`, bulk webparex reconcile — see §6.3 for call-volume math); per-row **Actions ▾** menu: Set Order ID, Print Label (`POST .../order-management/label-invoice`), Schedule Pickup (`POST .../schedule-pickup`), Cancel Order (`POST .../shipments/cancel`, gated on `CANCELLABLE_SHIPMENT_STATUSES = {new_order, pickup_scheduled}` AND presence of `shimozoInternalId`), Remove Row (local delete); 1st/2nd Call outcome dropdown (`POST .../shipments/call`); Comment editor (`POST .../shipments/comment`).
- **Business rule**: `isAutoConfirmed()` (line 312) forces "Order Confirmed"/"confirmed" render-time override for PREPAID orders or orders tagged `PPCOD`, on both the COD badge and both call buttons — **never written to DB**, purely a display override, always wins over a real stored outcome.
- Only **2nd Call + `ORDER_CANCEL`** triggers a real Shimozo+Shopify cancel (`cancelChannelOrder:true`); 1st Call's own cancel option is always local-only.
- Stat cards (Total, Delivered %, In Transit, RTO %, Shipping Cost sum) computed client-side, no server aggregation.

### 3.2 Confirmed Shipment

Fulfillment queue: orders confirmed (Shopify tag `COD_CONFIRMED` or 1st/2nd Call = Order Confirmed) already in Shimozo (`new_order` status) with no courier assigned yet.

- **Data**: `GET /api/shipmozo/confirmed-shipments` + `GET /api/shipmozo/wallet-balance` (shown as a stat card, red if `< 500`).
- **Columns**: checkbox, Order, Customer, Mobile, Items, Type, Order Value, Pincode, Action.
- **AssignCourierModal** (v1 API, per-order): Fetch Rates → `POST /api/shipmozo/rate-calculator` (deliberately **omits `order_id`** — a documented Shipmozo quirk where including it makes the API ignore explicit pincodes and fail, §7.4); Ship Now → 3-step chain: `PUT /api/shipmozo/warehouses` (associate warehouse — a previously-missing step, "Issue A" fix) → `POST /api/shipmozo/assign-courier` (courier_id = v1 rate-calculator's own id, **never substituted**, §7.4) → `POST /api/shipmozo/schedule-pickup` if needed → `GET /api/shipmozo/order-detail/{id}?retryAwb=1` to pull the fresh AWB. "Ship cheapest to all remaining" bulk button loops this per order.
- **BulkAssignCourierModal** (separate webparex path): `POST /api/shipmozo/order-management/bulk-assign-courier` — single request, all selected orders, one courier, using the **third distinct id space** (`courier_company_service_type_id` from the courier catalog, §7.4).

### 3.3 Create Order

Manual single-order entry form → `POST /api/shipmozo/push-order`. No listing, filters, or bulk actions.

### 3.4 Rate & Serviceability

Form + results, no persistence: **Check Serviceability** (`POST .../pincode-serviceability`) and **Calculate Rates** (`POST .../rate-calculator`).

### 3.5 Warehouses

`GET /api/shipmozo/warehouses` listing (Title/ID/Contact/Pincode/City-State/Default/Status) + **Create Warehouse** form (`POST .../warehouses`). Read-only listing, no per-row actions.

### 3.6 RTO (UI label is "RTO", not "Returns/RTO")

**Rebuilt to match the P&L page's RTO logic exactly** (wallet-passbook-derived, not `Shipment.status`-derived — see §7.2). `GET /api/shipmozo/rto/list?dateFrom&dateTo`, reason enrichment via `POST /api/shipmozo/ndr/track` (reused from NDR). Columns: Order, Customer, Origin Status, Reason, Request, AWB, Courier, Order Value, RTO Date. Single reason-filter dropdown. Manual "Log a New Return" form → `POST /api/shipmozo/push-return-order`.

### 3.7 COD Remittance

`GET /api/shipmozo/cod-remittance` (combines v1 `/get-cod-remittance` + webparex `getCodBalance` in one route). Client-side date filtering only (v1 has no server-side date param for this endpoint — confirmed via live probe). Columns: Batch ID, Generated, Orders, COD Collected, eCOD Charge, Net Payable, Status, Payment Date, Bank Ref. Read-only, no actions; static banner notes NDR actions aren't available via this API.

### 3.8 NDR

`GET /api/shipmozo/ndr/list?dateFrom&dateTo` (webparex, `NDR_FIXED_PARAMS`: `webparex_status=UNDELIVERED, is_RTO=NO, order_process=FORWARD`) + bulk `POST /api/shipmozo/ndr/track` for live tracking per listed AWB. Columns: Order, Customer, AWB, Courier, Status, Type, Cost, NDR Comments, Shipmozo ID, Est. Delivery, Synced, NDR Actions.

- **Reattempt**: per-row → `POST /api/shipmozo/ndr/reattempt` (webparex `/customer/ticket/create`, dedup-checked); **Auto-raise for all** bulk variant with randomized stagger.
- **Mark RTO**: `POST /api/shipmozo/ndr/rto` — **explicitly local-only stub**, `submitRtoToShipmozo()` (`app/api/shipmozo/ndr.ts`) always returns `{ok:false}` — no confirmed RTO ticket category exists at Shipmozo yet.
- **NdrCallButton**: internal team call-outcome log (`CALL_CONFIRMED | REFUSED_ON_CALL | NOT_REACHABLE`) via `POST /api/shipmozo/ndr/call`, separate from courier-tracking-derived refusal detection (`REFUSAL_PHRASES` regex list, `app/api/shipmozo/ndr.ts`).
- **TicketChatModal** (shared with Out For Delivery): `GET /api/shipmozo/ndr/ticket?id=`, send via `POST /api/shipmozo/ndr/ticket/comment`.

### 3.9 Print Labels (most complex tab)

- Summary: `GET /api/shipmozo/print-labels?dateFrom&dateTo` (live panel total/product breakdown/no-printable-id count).
- Rows: `GET /api/shipmozo/order-management/list?dateFrom&dateTo` — does a **live webparex reconcile on every load**.
- Filter: Not Printed (default) / Printed / All.
- Bulk actions on selected rows: **Generate Labels** (`POST /api/shipmozo/print-labels`, streamed NDJSON progress, chunked 5-at-a-time server-side — `LABEL_BATCH_CHUNK_SIZE=5` hard cap, `app/api/shipmozo/order-management.ts` and `print-labels.ts`); **Export Pick List** (`POST /api/shipmozo/pick-list` → `.xlsx` download, filename hardcodes `zyvor`); **Generate Manifest** (`POST /api/shipmozo/order-management/manifest-bulk`).
- Per-row Actions ▾: Generate Manifest, Label, Invoice (GST defaults to `"3"` — matches Zyvor's 3% GST rate), Add Order Tags, Mark as Not Printed, Cancel Shipment/Order.
- `labelPrinted` is **AWB-aware**: a re-book under a new AWB reads as "not printed" again automatically even if the old print timestamp is still in the DB.

### 3.10 Report

Purely local-DB aggregation, zero external calls. `GET /api/shipmozo/report?start&end`. Stat cards (Total Shipments, Delivered %, RTO %, NDR count), Status Breakdown donut, Courier Performance table (min-volume-gated best/worst highlighting, `MIN_VOLUME_FOR_RATE=10`, `COURIER_MIN_VOLUME=20`, `TOP_N=10` per `app/api/shipmozo/report/route.ts`), 3 City Rank cards (Delivered/RTO/RTO Rate).

### 3.11 Out For Delivery

Architecturally identical to NDR (same webparex pattern), **monitoring-only** — no reattempt/RTO/call actions, just visibility + ticket viewing (reuses NDR's `TicketChatModal`). `GET /api/shipmozo/ofd/list?dateFrom&dateTo`. Columns: Order, Customer, Mobile, AWB, Courier, Status, Type, Cost, Est. Delivery, Synced, Tickets.

---

## 4. Data Sources & External Services

### 4.1 Shipmozo — webparex.in (internal panel API, reverse-engineered)

**Client**: `app/api/shipmozo/webparex-client.ts`. **Auth**: Bearer JWT, auto-minted via `POST /customer/login?from=WEB&_t={ms}` (body `{username,password,requested_from:"WEB"}`, token at `data[0].token`) from `WEBPAREX_USERNAME`/`WEBPAREX_PASSWORD`. **Not brand-prefixed** — one shared panel account/token for whichever brand(s) share that Shipmozo panel login (Zyvor, per project history).

**Token cache**: 3-tier fallback — in-memory → `prisma/webparex-token.json` (shared file, write-then-rename to avoid torn reads) → `WEBPAREX_TOKEN` env (manual emergency override). Refreshes 24h ahead of the JWT's own `exp` (`REFRESH_BUFFER_MS`). Failed mint → 5-minute cooldown circuit breaker (`MINT_FAILURE_COOLDOWN_MS`) to avoid hammering the login endpoint into an account lockout. A 401 status OR JSON body `{status:"INVALID_CREDENTIALS"}` both self-heal with one forced-refresh retry.

**Rate limiter** (in-process, app-side): sliding 60s window, `RL_SAFE_BUDGET=180`, `RL_MAX_CONCURRENT=3`, priority-sorted queue (`WEBPAREX_PRIORITY.LOW/NORMAL/HIGH`), tightens to concurrency-1 if the server's own `x-ratelimit-remaining` header drops below 20. 429s retry up to 4 times with server-`retry-after`-based backoff, capped 120s. This queue is the single chokepoint for **every** webparex caller inside the Next.js process (NDR, OFD, print-labels, cancel, wallet, cod-balance, order-management) — but **not** shared with the standalone cron script (`scripts/sync-zyvor.mjs`), which has its own independent pacing (§6).

**Endpoints used** (18 distinct paths):

| Endpoint | Method | Feature(s) |
|---|---|---|
| `/customer/login` | POST | Token minting |
| `/customer/orders` | GET | NDR list, OFD list, Print Labels/pick-list/order-management/bulk-assign source, manual Sync Statuses, cron's `syncActiveShipments`/`importNewShipments` (via v1 elsewhere, see below) |
| `/customer/ticket/create` | POST | NDR Reattempt |
| `/customer/ticket` | GET | Open-ticket dedup check (NDR), ticket-status join (OFD) |
| `/customer/ticket/details` | GET | Ticket conversation view (NDR + OFD, shared modal) |
| `/customer/ticket/update` | POST | Send ticket comment |
| `/customer/track-order` | GET | NDR/RTO tracking-derived reason + refusal detection |
| `/customer/manifest/generate` | POST | Manifest / Manifest-bulk |
| `/customer/order/product` | POST | Invoice line-item fetch |
| `/customer/order/invoice` | POST | Get Invoice |
| `/customer/order-tags` | GET | Available tags list |
| `/customer/order/tag` | POST | Set tags (replaces, doesn't append) |
| `/customer/order/processing` | GET | Courier catalog (bulk-assign courier picker) |
| `/customer/order/bulk-assign` | POST | Bulk Assign Courier |
| `/customer/order/label` | POST | Single label + batched thermal-label generation (chunk size 5) |
| `/customer/order/cancelling` | POST | Real shipment/order cancel |
| `/customer/wallet-detail` | GET | Wallet balance display |
| `/customer/cod-remittance/balance` | GET | COD Remittance running balance |
| `/customer/passbook` | GET | **Cron only** — wallet ledger sync (`scripts/sync-zyvor.mjs`) |

### 4.2 Shipmozo — shipping-api.com v1 (documented API)

**Client**: `app/api/shipmozo/client.ts`. **Auth**: static `public-key`/`private-key` HTTP headers, no token exchange. Resolved per-brand: `{BRAND}_SHIPMOZO_PUBLIC_KEY`/`_PRIVATE_KEY` env → `{brand}:shipmozo_public_key`/`_private_key` Setting rows; Towish gets legacy un-prefixed fallbacks. Zyvor uses `ZYVOR_SHIPMOZO_PUBLIC_KEY`/`ZYVOR_SHIPMOZO_PRIVATE_KEY`.

**Endpoints used** (20 distinct paths): `/login`, `/info`, `/get-order-detail/{id}`, `/get-order-label/{awb}`, `/assign-courier`, `/auto-assign-order`, `/cancel-order` (legacy, distinct from webparex cancel), `/get-cod-remittance`, `/pincode-serviceability`, `/push-order`, `/push-return-order`, `/rate-calculator`, `/get-return-reason`, `/schedule-pickup`, `/track-order`, `/get-warehouses`, `/create-warehouse`, `/order/update-warehouse`.

**Real observed rate limit** (per `scripts/sync-zyvor.mjs` comment, empirically confirmed): ~500 requests per ~24-30s rolling window, shared across ALL callers of one key pair.

### 4.3 Shopify

**Client**: `lib/shopify.ts`. Per-brand credentials (`{BRAND}_SHOPIFY_STORE/_ACCESS_TOKEN/_CLIENT_ID/_CLIENT_SECRET`), Towish gets legacy fallbacks. Zyvor: static `ZYVOR_SHOPIFY_ACCESS_TOKEN` present, but `resolveToken()` (`lib/shopify.ts:66-85`) prefers minting fresh via `client_credentials` grant (cached ~24h) when `clientId`+`clientSecret` are set — Zyvor's custom-app OAuth is the live path, static token is the fallback.

**Data fetched**:
- `fetchShopifyOrders()` — GraphQL, `orders(first:250, query:"created_at:>...")`, paginated, API version `2024-01`.
- `fetchShopifyProducts()` — GraphQL, product catalog for Settings' Product Costs editor.
- `fetchSalesAnalytics()` — **ShopifyQL** (`FROM sales SHOW gross_sales, discounts, returns, net_sales, taxes, total_sales SINCE ... UNTIL ...`) — the P&L page's authoritative Revenue source, matching exactly what a merchant sees in Shopify Analytics (not re-derived from local `Order` rows, which lack per-line-item/discount/return breakdown).

### 4.4 Meta Graph API

**Client**: `lib/meta.ts` (app-side, for the `/meta` page's on-demand fetches) + `scripts/meta-sync-zyvor.mjs` (cron, direct fetch, `v20.0`). Zyvor's real ad account is not yet MCP-eligible, so unlike Towish/Shukham (which sync via Claude MCP through `scripts/meta-sync.mjs`), Zyvor has its own standalone script using a manually-generated long-lived token stored as `Setting` rows (no dedicated env vars). Pulls: account-level daily insights (spend/impressions/reach/clicks/ctr/purchases via `actions`/`action_values`), ad metadata, ad-level daily insights, platform-breakdown daily insights (`publisher_platform`). Writes `DailyMetric`, `MetaAdHealth`, `MetaPlatformInsight`.

### 4.5 GoKwik

Referenced only indirectly — not a live API integration in this codebase. Role (per schema comments and constants):
- COD confirmation tags land on Shopify orders as `COD_CONFIRMED`/`COD_CANCELLED` (`prisma/schema.prisma:288` comment) — read passively from `Order.tags`, not pushed to by this app.
- `FIXED_MONTHLY_COSTS.goKwik = 4720` (`lib/constants.ts:39`) is a flat cost-tracking line item in the P&L/Settings "Rental" section (Towish legacy default; other brands configure their own via Settings).
- No GoKwik webhook/API client file exists in the repo — its role here is entirely as an upstream tag-writer that this dashboard reads, plus a manually-entered cost line.

### 4.6 AI services

| Service | Used by | Purpose |
|---|---|---|
| Anthropic API (`ANTHROPIC_API_KEY`) | Prompt page, Chat agent (`api` mode), Content Automation `claude.ts` | Text generation — prompt writing, chat replies, product content scripts |
| claude.ai web session (Playwright) | `scripts/claude-worker.mjs`, Chat agent (`web` mode, default) | Free-tier chat backend, no API credit spent |
| OpenAI API (`OPENAI_API_KEY`, `gpt-image-1`) | Content Automation `openai.ts` | Paid image generation, fallback when ChatGPT worker unavailable |
| chatgpt.com web session (Playwright) | `scripts/chatgpt-worker.mjs` | Free image generation via ChatGPT subscription (`IMAGE_BACKEND=chatgpt`) |
| Instagram web UI (Playwright) | `scripts/instagram-worker.mjs` | Auto-posting generated content, no Graph API |

### 4.7 Credentials — env var inventory (names only)

From live `.env.local` (64 lines total):

```
ANTHROPIC_API_KEY, AUTH_SECRET, BIGSHIP_ACCESS_KEY, BIGSHIP_PASSWORD, BIGSHIP_USERNAME,
CHATGPT_PROFILE_DIR, CHATGPT_WORKER_URL, CLAUDE_CHAT_BACKEND, CLAUDE_WORKER_URL,
DASHBOARD_PASS_HASH, DASHBOARD_USER, IMAGE_BACKEND, META_ACCESS_TOKEN, META_AD_ACCOUNT_ID,
NEXT_PUBLIC_COGS_PERCENT (unused, §9), NEXT_PUBLIC_SHIPPING_COST (unused, §9),
OPENAI_API_KEY, SHOPIFY_ACCESS_TOKEN, SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET,
SHOPIFY_REDIRECT_URI, SHOPIFY_STORE_DOMAIN, SHUKHAM_META_AD_ACCOUNT_ID,
SHUKHAM_SHOPIFY_ACCESS_TOKEN, SHUKHAM_SHOPIFY_CLIENT_ID, SHUKHAM_SHOPIFY_CLIENT_SECRET,
SHUKHAM_SHOPIFY_STORE, SHUKHAM_WA_APP_SECRET, SHUKHAM_WA_PHONE_ID, SHUKHAM_WA_TOKEN,
SHUKHAM_WA_WABA_ID, TOWISH_META_AD_ACCOUNT_ID, TOWISH_SHOPIFY_ACCESS_TOKEN,
TOWISH_SHOPIFY_CLIENT_ID, TOWISH_SHOPIFY_CLIENT_SECRET, TOWISH_SHOPIFY_STORE,
WEBPAREX_PASSWORD, WEBPAREX_TOKEN, WEBPAREX_USERNAME, ZYVOR_SHIPMOZO_PRIVATE_KEY,
ZYVOR_SHIPMOZO_PUBLIC_KEY, ZYVOR_SHOPIFY_ACCESS_TOKEN, ZYVOR_SHOPIFY_CLIENT_ID,
ZYVOR_SHOPIFY_CLIENT_SECRET, ZYVOR_SHOPIFY_STORE
```

**Notable gaps for Zyvor**: no `ZYVOR_META_*`, no `ZYVOR_WA_*` — both live as `Setting` DB rows instead (deliberate, per §2.10). No `DATABASE_PATH`/`ZYVOR_DATABASE_PATH` set in `.env.local` (both fall back to their `path.join(process.cwd(), "prisma", ...)` defaults, `lib/db.ts:145,150`).

---

## 5. Database Schema

29 tables total, split across `prisma/dev.db` (Towish/Shukham + shared `Setting`) and `prisma/zyvor.db` (Zyvor's isolated copy of every brand-scoped model). Live row counts in `zyvor.db` at audit time:

| Table | Rows | Note |
|---|---|---|
| `Order` | 1,338 | |
| `Shipment` | 1,340 | |
| `WalletTransaction` | 1,682 | |
| `ShipmentTrackingEvent` | 28,692 | **largest table by far** — append-only scan log, only indexed implicitly via no explicit index in schema (§9, §10) |
| `NdrAction` | 371 | |
| `OrderCall` | 140 | |
| `MetaAdHealth` | 933 | |
| `ShipmentCancelLog` | 20 | |
| `OrderComment` | 22 | |
| `NdrCall` | 19 | |
| `WaMessage`, all `Wa*` tables | 0 | WhatsApp never used for Zyvor |

### 5.1 Core commerce models

- **`Order`** (`schema.prisma:274-292`) — `id` (Shopify GID, PK), `brand`, `name`, `createdAt`, `customerName`, `totalPrice`, `financialStatus`, `fulfillmentStatus`, `lineItemCount`, `lineItems` (JSON string), `phone`, `email`, `checkoutId`, `tags` (JSON array, incl. GoKwik's `COD_CONFIRMED`/`COD_CANCELLED`). Index: `[brand, createdAt]`. Written by: `sync-zyvor.mjs` Stage 1, `/api/refresh`, `/api/ingest` (legacy Towish-only). Read by: nearly every module.
- **`Shipment`** (`schema.prisma:41-114`) — the central shipping record. `provider` (`shipmozo`|`bigship` legacy), `orderId` (Shipmozo order_id, unique), `bigshipOrderId` (legacy, unique), `awbNumber`, `status`, `rtoDelivered` (bool — true once RTO leg *physically* completes, distinct from `status==="rto"` which can mean in-progress or done), `orderTags` (JSON, webparex tags captured at bulk-sync time), `shimozoInternalId` (webparex's numeric internal id — required by label/cancel endpoints, distinct from `orderId`/AWB), `courierId` (v1 rate-calculator id, **not** any webparex id space — a documented 3-way id-space separation, §7.4), consignee/push-order fields (shared by Push-Order and Push-Return-Order), `labelPrintedAt`/`labelPrintedAwb`/`labelPrintBatch` (AWB-aware print-state tracking, rebuilt 2026-08-24). 5 composite indexes for Report-tab aggregation (`[brand,provider,orderDate/status/consigneePinCode/consigneeCity]`).
- **`ShipmentTrackingEvent`** (`schema.prisma:117-128`) — append-only scan-detail log, one row per courier checkpoint. No unique constraint, no dedup — pure insert-only (§9, §10).

### 5.2 Internal call-center / ops models (never synced externally)

- **`OrderCall`** (`schema.prisma:296-306`) — unique `(brand, orderName, callNumber)`, `callNumber` 1 or 2, `outcome` (`ORDER_CONFIRMED|ORDER_CANCEL|NOT_REACHABLE`).
- **`OrderComment`** (`schema.prisma:310-319`) — unique `(brand, orderName)`, one comment per order, overwritten each save.
- **`NdrCall`** (`schema.prisma:156-165`) — unique `(brand, orderName)`, `outcome` (`CALL_CONFIRMED|REFUSED_ON_CALL`), separate from the courier-tracking-derived refusal detection.
- **`ShipmentCancelLog`** (`schema.prisma:171-183`) — audit trail for every real Shimozo cancel attempt, success or failure, with raw webparex response.

### 5.3 Shipmozo cache/mirror models

- **`Warehouse`** (`schema.prisma:225-246`) — unique `(brand, shipmozoId)`, cached mirror of Get-Warehouses.
- **`ShipmozoReturnReason`** (`schema.prisma:213-221`) — unique `(brand, shipmozoId)`, cached mirror of Get-Return-Reason.
- **`ShipmozoRateQuote`** (`schema.prisma:187-200`) — full request+response log per rate-calculator call, "nothing consumes this yet — captured for later" (schema comment).
- **`ShipmozoPincodeCheck`** (`schema.prisma:203-210`) — audit log of every serviceability check.
- **`WalletTransaction`** (`schema.prisma:254-272`) — unique `(brand, passbookId)`, the real webparex passbook ledger, `amount` signed (DEBIT negative/CREDIT positive), `category` (`FORWARD_SHIPPING|RTO_SHIPPING|CANCEL_REFUND|OTHER`, derived from `narration` at sync time), `orderId` links to `Shipment.orderId`. Indexes: `[brand,txnDate]`, `[brand,orderId]`. This is the P&L/RTO module's ground truth (§7.2).
- **`NdrAction`** (`schema.prisma:134-149`) — locally-queued NDR reattempt/RTO requests; `status` real for REATTEMPT (`TICKET_RAISED|ALREADY_OPEN|FAILED`), permanently `QUEUED` for RTO (no confirmed Shipmozo endpoint exists, §3.8).

### 5.4 Cost/pricing models

- **`ProductCost`** (`schema.prisma:321-334`) — unique `(brand, productId)`, `product/transport/packaging/shipping/transactionFee` fields. `transactionFee` is settable in Settings but **never read by the P&L page** (dead field in that context, §7.1/§9).
- **`ProductPriceHistory`** (`schema.prisma:336-347`) — unique `(brand, productType, variant, effectiveFrom)`. `lib/productPrices.ts` is confirmed **dead code**, unreferenced anywhere else in the app.

### 5.5 Metrics/analytics models

- **`DailyMetric`** (`schema.prisma:425-441`) — composite PK `(date, brand)`, the cross-source daily rollup (Meta spend/impressions/clicks/purchases/roas + Shopify orders/revenue/quantity). Written via **raw libsql `ON CONFLICT` SQL**, not Prisma's `.upsert()` — a deliberate workaround for "Prisma 7 + libsql adapter generates invalid ON CONFLICT SQL for composite PKs" (comment in `scripts/sync-zyvor.mjs`).
- **`MetaAdHealth`**, **`MetaPlatformInsight`**, **`MetaCreative`** — per-brand Meta Ads mirrors (§4.4, §2.3).
- **`MetaAdvisorMessage`** (`schema.prisma:383-388`) — **no brand column** — a single global AI-advisor conversation thread shared across brands (structurally excludes Zyvor since the advisor logic only reads `mainDb`, §2.3).
- **`ChatMessage`** (`schema.prisma:349-355`) — brand-scoped chat history for the Chat agent.

### 5.6 WhatsApp models (`schema.prisma:443-550`)

`WaContact` (unique `brand+phone`), `WaTemplate` (unique `brand+key`), `WaAutomation` (unique `brand+trigger`), `WaMessage` (delivery log, no unique constraint), `WaCampaign`, `WaEvent` (unique `brand+dedupeKey`, the delayed-send/dedup queue). All present in `zyvor.db` schema but **zero rows** — feature never activated for Zyvor.

### 5.7 Brand-agnostic / shared models

`Setting` (`schema.prisma:22-25`, simple `key→value`, lives only in `mainDb` — brand isolation is done via `"{brand}:{key}"` string-prefixing in application code, not a schema column) and `Expense`/`BankEntry` (have a `brand` column and exist in both DBs per the split, but conceptually simple ledgers).

---

## 6. Sync & Background Jobs

### 6.1 Installed cron schedule (ground truth: `crontab -l`)

```
*/5  * * * * flock -n /tmp/zyvor-sync.lock       node scripts/sync-zyvor.mjs       >> logs/sync-zyvor.log 2>&1
*/30 * * * * flock -n /tmp/meta-sync-zyvor.lock   node scripts/meta-sync-zyvor.mjs   >> logs/meta-sync-zyvor.log 2>&1
```

Both non-blocking (`flock -n` — an overlapping slow run causes the new invocation to exit immediately, not queue). **No systemd timers exist for either script** — `scripts/systemd/*.service` only cover the ChatGPT/Xvfb worker and the (unused, stale) main-app unit. Cron+flock is the sole scheduler for Zyvor's sync.

### 6.2 `scripts/sync-zyvor.mjs` (700 lines) — 5 stages per run

| # | Stage | Cadence | What it does |
|---|---|---|---|
| 1 | `syncShopify()` | Every run, incremental | GraphQL `orders(query:"updated_at:>{watermark}")`, watermark = `Setting["zyvor:last_shopify_sync_at"]`, captured *before* the fetch starts so a mid-run update isn't missed next cycle. First run: 90-day lookback. |
| 2 | `recomputeDailyMetrics()` | Every run | Pure local aggregation from all synced orders — no external calls. |
| 3 | `importNewShipments()` | Every run, serial | `GET /get-order-detail/{candidate}` (v1) per new order name not yet tracked. |
| 4 | `syncActiveShipments()` | Every run, `SKIP_STATUSES = [delivered, rto, cancelled]` scope | `GET /track-order` (v1) per non-terminal shipment, concurrency 6 via hand-rolled pool. Steady-state ~243 shipments checked/cycle. |
| 5 | `syncPassbook()` | Gated ≥25 min gap (`PASSBOOK_SYNC_MIN_GAP_MS`) | `GET /customer/passbook` (webparex), paginated, 3-day lookback buffer past last known txn date, stops early on an empty page. First run starts `2026-01-01`. |

**Empirical runtime** (from `logs/sync-zyvor.log`, 2,958 completed runs): steady-state 6-8s; every ~5th-6th run (passbook stage actually firing) ~64s.

**Idempotency**: `Order.upsert` on Shopify GID; `Shipment` dedup via in-memory Set check (not a DB-level upsert — a concurrent-run race is theoretically possible, mitigated only by `flock -n`); `WalletTransaction.upsert` on `(brand,passbookId)`; `DailyMetric` via raw `ON CONFLICT` SQL (Prisma 7 composite-PK workaround).

**Known non-fatal noise**: 1 shipment consistently fails `track-order` every cycle in the logs (`failed:1` every run) — never investigated/fixed.

### 6.3 Manual "Sync Statuses" button — `app/api/shipmozo/shipments/sync/route.ts`

Replaced an older design that made "1000+ sequential shipping-api.com calls, 5-7 min" (one `track-order` per AWB) with **paginated `GET /customer/orders`** (webparex), capped `MAX_PAGES=30`, typically ~10-30 total calls for ~1000 shipments (measured: ~10 pages/~5s for 971 orders). Queries full store history every invocation (not incremental). Includes rebooking-guard logic (cross-references stale vs. fresh internal ids when an order was cancelled-then-rebooked in the panel directly).

### 6.4 `scripts/meta-sync-zyvor.mjs` (250 lines)

Direct Meta Graph API `v20.0` calls (account insights, ad metadata, ad-level insights, platform-breakdown insights), paginated up to 40 pages/call. Date range auto-detects `since` from the latest `DailyMetric.date WHERE metaSpend>0`. Credentials read from `mainDb.Setting` (`zyvor:meta_access_token`/`zyvor:meta_ad_account_id`) — a **cross-database read** since this script otherwise writes to `zyvor.db`. Writes `DailyMetric`, `MetaAdHealth`, `MetaPlatformInsight` via raw libsql `ON CONFLICT`.

**Confirmed production bug**: `logs/meta-sync-zyvor.log` shows **1,008 occurrences of `SQLITE_BUSY: database is locked`** crashing the script (independently verified via `grep -c` against the live log file) — caused by this script and `sync-zyvor.mjs` writing to the same `zyvor.db` file on independent 5-min/30-min schedules with no shared lock beyond their own separate `flock` files (§9).

### 6.5 Backfill scripts (manual, one-off/re-run tools, not scheduled)

`backfill-zyvor.mjs`, `backfill-zyvor-tracking.mjs`, `backfill-cod-fields.mjs`, `backfill-passbook.mjs` (explicit comment: "the regular cron already backfills everything — this is a manual full-window re-verify"), `sync-zyvor-return-status.mjs`. All read the same `ZYVOR_SHOPIFY_*`/`ZYVOR_SHIPMOZO_*` env vars as the live cron script.

---

## 7. Key Business Logic & Derived Data

### 7.1 P&L formula chain (`app/[store]/pnl/page.tsx`, `lib/costs.ts`)

```
grossRevenue   = ShopifyQL gross_sales  (fallback: Σ Order.totalPrice if Shopify Analytics unreachable)
netRevenue     = ShopifyQL net_sales    (fallback: fallbackGross - cancelledRevenue - rtoRevenue)
gstCollected   = netRevenue × PNL_GST_RATE_BY_BRAND["zyvor"]   (0.03 — informational only, not fed back into any downstream line)
totalCOGS      = Σ_activeOrders (productCost + transport + packaging)     [productId/title-matched against ProductCost]
grossProfitAfterCOGS = netRevenue - totalCOGS
shimozoWalletDeduction = -Σ WalletTransaction.amount WHERE narration ∈ {"order shipping amount deducted","order rto amount deducted"}
contributionMargin = grossProfitAfterCOGS - shimozoWalletDeduction
transactionFees = Σ_activeOrders (order.totalPrice × 0.035)        [hardcoded TXN_FEE_RATE, page.tsx local const]
profitAfterFees = contributionMargin - transactionFees + cancelRefundInRange
rtoDeductionsNet = rtoPackaging(+₹30/order) + rtoProductCostReceived - rtoRevenueReversal
profitAfterRtoDeductions = profitAfterFees + rtoDeductionsNet
totalAdSpend    = metaSpend + prorated(goKwikEngage)
grossProfitAfterAds = profitAfterRtoDeductions - totalAdSpend
netProfit       = grossProfitAfterAds - prorated(rental) - prorated(aiModels)   [personal costs shown but NOT deducted]
```

Pro-ration formula used throughout: `(monthlyAmount / daysInMonth) × totalDays`, where `totalDays` = **count of `DailyMetric` rows actually present** in the selected range (not a literal calendar day-count) — a data gap silently shrinks the pro-rated share for that period.

### 7.2 RTO detection — "passbook is the single source of truth"

An order counts as RTO in a period **if and only if** it has an `"Order RTO amount Deducted"` `WalletTransaction` row dated in that period — `Shipment.status==="rto"`, `rtoDelivered`, and delivered-vs-in-transit state are **not** factors in this determination anymore (superseded design, documented in-code).

**"Passbook-event-dating"**: the date used to bucket an RTO into a P&L/RTO-tab period is the wallet transaction's own `txnDate` (when Shipmozo *actually deducted* the charge) — never `Order.createdAt`, never `Shipment.statusUpdatedAt`. This is why the order lookup map is built from the full unfiltered order set: an RTO event can land in a different period than when the order was placed.

**Refund netting**: separately sums `"order rto amount refund"` rows by orderId; if `totalDeducted - refunded <= 0`, the order is **dropped entirely** from the RTO set (not zeroed — excluded).

**Join path**: `WalletTransaction.orderId` (Shipmozo id) → `Shipment.orderId` → `Shipment.shopifyOrderName` → `Order.name` — always through `Shipment`, never a direct field. Built as pre-computed `Map`s, O(1) lookups, no per-row DB queries in the loop.

**Fallback constants** (`lib/constants.ts`), applied only when the real lookup is genuinely empty:

| Constant | Value | Applies when |
|---|---|---|
| `RTO_FALLBACK_SELLING_PRICE` | ₹700 | No linked `Order` row (Custom-channel order) or `order.totalPrice` is null/0 |
| `RTO_FALLBACK_PRODUCT_COST` | ₹90 | No line items, no matched `ProductCost` row, or matched row has `product<=0` |
| `RTO_PACKAGING_COST` | ₹30 | Unconditional, every RTO order |
| `RTO_RETURN_SHIPPING_COST` | ₹200 | **Defined but never used anywhere in the codebase** — dead constant |

Every fallback use pushes a visible warning banner on the P&L page (capped at 8 items + "N more").

### 7.3 Call/confirmation display overrides

`isAutoConfirmed()` (`app/[store]/shipping/page.tsx:312-314`): **PREPAID payment type OR `PPCOD` order tag** ⇒ force "confirmed" render on the COD badge and both 1st/2nd Call buttons — a pure display override, **never persisted**, always wins over any real `OrderCall` row. 1st Call additionally auto-shows "Order Cancelled" whenever `codStatus==="cancelled"`; 2nd Call does **not** get this override, staying clickable so it can trigger the real cancel. `effectiveCodStatus`/`effectiveCallOutcome` helpers are the single source of truth used by both cell rendering and "Not Set" filter logic, specifically to keep the two consistent.

### 7.4 Courier booking id-space separation (a documented, previously-buggy area)

Three **distinct** id spaces exist and must never be crossed:
1. **v1 rate-calculator's own `id`** — used as-is by `assign-courier` (v1). Never substituted with any webparex id (a 2026-08-19 bug/fix history: an earlier "fix" mixed the panel's `courier_company_id` into this call and broke bookings — reverted to the documented spec).
2. **Webparex's `courier_company_service_type_id`** — from the Courier Processing Catalog (`GET /customer/order/processing`), used only by `bulk-assign-courier`.
3. **The panel's own `courier_company_id`** — a third id space, referenced in-code only as a historical cautionary example, not used directly by any current call.

`rate-calculator` also **deliberately omits `order_id`** in its request body — including it makes Shipmozo ignore the explicit pincode and fail for orders not already associated in their system (a documented, tested quirk).

Non-serviceable-vs-retryable classification uses a regex (`/serviceable|not available|service.*not/i`) on the error message — fixed after a 2026-08-19 bug where *any* booking failure was wrongly read as a permanent serviceability verdict.

### 7.5 Status normalization quirk

`app/api/shipmozo/status.ts`: RTO check **must precede** the delivered check, because the string `"RTO Delivered"` contains the substring `"delivered"`; the delivered check itself uses exact match (not substring) since `"Undelivered"` also contains `"delivered"`. Only used by the 3 v1-based routes; `shipments/sync/route.ts` has its own separate `WEBPAREX_STATUS_MAP`.

---

## 8. Auth & Security

### 8.1 Dashboard session auth

Single global username/password pair (`DASHBOARD_USER`/`DASHBOARD_PASS_HASH` env (bcrypt hash since 2026-11-13), `app/api/auth/login/route.ts:5-7`) — **not per-brand**, one login for the whole multi-brand dashboard. On success, a JWT (`jose`, HS256, `AUTH_SECRET` env, 30-day expiry inside the token but a 7-day cookie `maxAge`, `lib/auth.ts:10-15`, `app/api/auth/login/route.ts:14-22`) is set as `towish_session`, `httpOnly:true`, `secure:false`, `sameSite:lax`. `secure:false` means the cookie is not marked HTTPS-only at the application layer — acceptable only because the app is never exposed directly (nginx terminates TLS and the app listens on localhost:3000, §1.4), but worth flagging as defense-in-depth debt if that topology ever changes.

`middleware.ts` verifies this token on every non-public route; `verifySessionToken()` (`lib/auth.ts:17-24`) just checks signature+expiry, no revocation list — a leaked token is valid until natural expiry.

### 8.2 Store-selection cookie

`active_store` (`STORE_COOKIE`, `lib/stores.ts:8`) — `httpOnly:false` (deliberately, so client components can theme the UI from it), carries no secret, 30-day expiry. This is the sole mechanism `getActiveBrand()` uses server-side to route every `/api/*` call to the right brand's DB and credentials.

### 8.3 Per-service credential resolution pattern (repeated across Shopify/Shipmozo/Meta/WhatsApp)

Consistent 2-3 tier fallback: `{BRAND}_{SERVICE}_*` env var → (Towish-only legacy un-prefixed env var) → `{brand}:{service}_*` row in the shared `Setting` table (`mainDb`, even when the active brand is Zyvor — Settings always live in the main DB). This means Zyvor's Meta and WhatsApp credentials are **DB-stored, not env-stored** — visible in plaintext to anyone with `mainDb` read access (no field-level encryption on `Setting.value`), unlike Shopify/Shipmozo which are env-var-backed for Zyvor specifically.

### 8.4 Webparex token auto-refresh (full mechanism, see also §4.1)

Login endpoint `POST /customer/login` mints a Bearer JWT from `WEBPAREX_USERNAME`/`WEBPAREX_PASSWORD`. Cache priority: in-memory → `prisma/webparex-token.json` (shared file, both the Next.js app and the standalone cron script read/write it — the cron script duplicates the caching logic byte-for-byte since it can't `import` a `.ts` module) → `WEBPAREX_TOKEN` env (manual override). Refresh trigger: proactive 24h-ahead-of-`exp` check, plus reactive self-heal on 401/`INVALID_CREDENTIALS`. Failed refresh degrades gracefully to the last-known-valid token (logged loudly) rather than crashing, only throwing once truly nothing valid remains. 5-minute cooldown after a failed mint attempt to avoid lockout risk.

### 8.5 Exposure risks identified

- **Shared webparex account across brands, no brand isolation at the credential layer** — if this Shipmozo panel account is ever shared beyond Zyvor, there's no code-level barrier stopping a webparex call issued under one brand's request context from touching another brand's shipment data (mitigated today only by Zyvor being the sole active user of this path).
- **`Setting.value` stored as plaintext** — Meta tokens, WhatsApp tokens, Shipmozo keys (for brands using the Setting fallback) are all readable by anything with DB file access; no encryption-at-rest for secrets in this table.
- **`/api/ingest` legacy endpoint** (`app/api/ingest/route.ts`) uses a single static `Bearer {AUTH_SECRET}` check — the same secret that signs session JWTs is reused as a bearer-token shared secret for a second, unrelated purpose (key reuse across trust boundaries).
- **`/api/refresh` route hardcodes `HOME: "/home/ubuntu"`** (`app/api/refresh/route.ts:16`) when spawning `meta-sync.mjs` — the live box's actual user is `gkguest`, not `ubuntu` (confirmed via `pm2 show dashboard` → `exec cwd: /home/gkguest/Towish-dashboard`). This is a real path mismatch, though it only affects the Towish/Shukham Claude-MCP meta-sync path, not Zyvor's dedicated script.

---

## 9. Known Fragilities & Tech Debt

1. **SQLITE_BUSY crashes — actively occurring, not hypothetical.** `sync-zyvor.mjs` (every 5 min) and `meta-sync-zyvor.mjs` (every 30 min) write to the same `zyvor.db` file with no shared lock (their `flock` files are separate, only preventing self-overlap). Confirmed **1,008 occurrences** in `logs/meta-sync-zyvor.log`, crashing that script outright with no try/catch around the write loop. **Highest-priority fix** — trivial (shared flock file, or WAL-mode SQLite, or route both through one writer process).
2. **No real migration history.** Single `prisma/migrations/20260601_init` (24 lines) against a 29-model schema reached entirely via `prisma db push`. No rollback path if a future push corrupts data; schema drift between environments is undetectable without manual diffing.
3. **`ResilientClient` self-healing wrapper papers over an unexplained root cause.** `lib/db.ts:32-37` documents a 2026-08-20 outage (every query timing out after ~21h uptime on an otherwise-healthy idle connection) that was "never pinned down" — the fix (health-check + proactive 4h recycle) assumes recurrence rather than fixing the actual cause. If the underlying libSQL/adapter bug is more severe under real concurrent load, this masks symptoms rather than the disease.
4. **`Shipment` creation isn't atomically deduped.** `importNewShipments()` in the cron checks an in-memory `existingNames` Set before creating a row — no DB-level unique constraint enforces this — so a race between two concurrent runs (only currently prevented by `flock -n`) could double-insert. `orderId`/`bigshipOrderId` do have `@unique`, but `shopifyOrderName` does not.
5. **`getActiveBrand()` defaults to `"towish"` silently** (`lib/activeStore.ts:8-11`) whenever the cookie is missing — any cron/curl/script call to an `/api/*` route without the cookie silently operates on Towish data instead of erroring. Combined with Setting-table credential fallback resolution, a misconfigured caller could write to the wrong brand's data without any error surfaced.
6. **`ShipmentTrackingEvent` has no unique constraint and no explicit index beyond the implicit PK** — pure append-only insert, already at 28,692 rows for ~1,340 shipments (~21 events/shipment average). At 10x order volume this becomes ~290K rows with no `[brand, orderId]` or `[brand, awbNumber]` composite index to make lookups (used by NDR/RTO reason enrichment, chat agent's `getOrderTimeline`) fast.
7. **Cross-database read in `meta-sync-zyvor.mjs`** — reads `zyvor:meta_access_token` from `mainDb` while writing to `zyvor.db`, meaning a `mainDb` outage/lock silently breaks Zyvor's Meta sync even though Zyvor's own DB is healthy.
8. **Dead/unused code accumulating**: `lib/productPrices.ts` (fully dead), `ProductCost.transactionFee` field (settable in UI, never read by P&L), `RTO_RETURN_SHIPPING_COST` constant (defined, never used), `NEXT_PUBLIC_COGS_PERCENT`/`NEXT_PUBLIC_SHIPPING_COST` env vars (present in `.env.local`, zero code references), `CHAT_TOOLS` schema array in `tools.ts` (defined Anthropic-style, never passed to any API call since routing is deterministic), `/api/bank` (full CRUD route with zero frontend consumer).
9. **Meta Ads module has real functional gaps for Zyvor masked by the absence of a guard.** `hasMetaAds:false` is decorative — the nav link, the page, and the API calls all work, but the page's hardcoded "Towish · Shukham" subtitle and binary brand-badge logic actively mislabel Zyvor data if any exists, and the AI Advisor structurally can never include Zyvor (mainDb-only design). This is worse than a hard block: it's a partially-working experience with silent mislabeling.
10. **Content Automation has 3 different brand-inclusion rules across its own surfaces** (legacy `[store]` page excludes Zyvor; top-level analyze/generate include it; push-shopify/collections exclude it) — a maintainer adding a new brand-gated feature here has no single source of truth to check against; easy to introduce yet another inconsistent exclusion.
11. **`makeLineMatcher`'s substring fallback is O(orders × lineItems × configuredProducts)** in the worst case (`lib/costs.ts`, used for both COGS and RTO product-cost matching) — only triggered for legacy orders lacking a `productId`, negligible today at Zyvor's catalog size, but a latent quadratic-ish cost if the product catalog grows substantially.
12. **`/api/shipmozo/wallet-transactions` and `/api/shopify/orders` (as called from P&L) fetch full/unbounded history every page load** — no server-side pagination on either. Documented as an intentional current tradeoff, but both grow linearly with store age with no cap.
13. **Two deployment mechanisms committed to the repo (Docker + PM2) but only one live**, plus a stale systemd unit referencing a different user/path (`ubuntu` vs. live `gkguest`) — an operator following `scripts/systemd/towish-dashboard.service` or `deploy.sh` verbatim today would deploy incorrectly or redundantly.
14. **Webparex credentials are not brand-scoped in env**, unlike every other integration in this codebase — the single shared `WEBPAREX_USERNAME`/`PASSWORD`/`TOKEN` pattern is an outlier against the otherwise-consistent `{BRAND}_*` convention, and would need a real refactor (brand-aware credential resolution in `webparex-client.ts`, matching `client.ts`'s pattern) before a second brand could safely use its own Shipmozo panel login.
15. **One shipment consistently fails `track-order` every single 5-min cron cycle** (visible in `sync-zyvor.mjs` logs as `failed:1` every run) — never triaged; a permanently-broken AWB silently retried forever at zero cost today, but a pattern worth generalizing a "give up after N failures" circuit breaker for before failure counts grow.

---

## 10. Scaling & Optimization Opportunities

### 10.1 What breaks first at 5x-10x order volume

- **`ShipmentTrackingEvent`** (already 28,692 rows / 1,340 shipments) would reach ~145K-290K rows. Every NDR/RTO reason lookup and the chat agent's `getOrderTimeline` query this table — add `@@index([brand, orderId])` and `@@index([brand, awbNumber])` proactively, before query latency becomes visible.
- **Shipments tab's "load everything into client memory, filter client-side" pattern** (`app/[store]/shipping/page.tsx` — Shipments, Confirmed Shipment, NDR, OFD, Print Labels all do this) scales linearly with shipment count and is already handling ~1,089+ rows client-side with no virtualization. At 10x volume (~10K+ rows) this becomes a real browser-memory/render-time problem — needs server-side pagination + filtering, or at minimum windowed/virtualized table rendering.
- **`sync-zyvor.mjs` Stage 4 (`syncActiveShipments`)** polls every non-terminal shipment every 5 minutes with concurrency 6. As order volume grows, the "non-terminal" working set grows too (steady-state currently ~243) — at 10x this could approach 2,000+ concurrent-eligible shipments per cycle, straining both the v1 API's ~500-req/24-30s budget and the 5-minute cadence itself (a full pass might not complete before the next cron tick fires, especially compounded by `flock -n` dropping the overlapping run entirely rather than queuing it).
- **The "Sync Statuses" manual button's full-history query** (queries from `earliest.orderDate - 1 day` through today, every single invocation) will keep growing in page count as store history accumulates — already ~10-30 webparex calls; at 10x history this could exceed the 30-page cap (`MAX_PAGES=30`), silently truncating older orders from the reconcile.
- **P&L's unbounded `WalletTransaction`/`Order` fetches** (§9.12) will directly slow every P&L page load as these tables grow — currently 1,682 and 1,338 rows respectively; at 10x this is a meaningfully larger JSON payload and client-side `useMemo` recomputation on every load.
- **`SQLITE_BUSY` contention** (§9.1) gets *more* frequent, not less, as both cron scripts' work-per-run grows with data volume — longer write transactions mean longer lock-hold windows, more overlap opportunity.

### 10.2 Concrete over-fetching / redundant-call opportunities

- **Print Labels' `GET /api/shipmozo/order-management/list` does a live webparex reconcile on every single page load** — for a page an operator might refresh frequently during a bulk-labeling session, this is a full external round-trip every time rather than a cached view refreshed on an explicit action.
- **NDR/OFD's 5-minute in-memory caches** (`ndr.ts`, `ofd.ts`) are a reasonable pattern already in place — worth extending to Print Labels' list-load and the Shipments tab's full-table fetch if user-visible latency becomes an issue.
- **`meta-sync-zyvor.mjs` refetches full ad metadata (not date-scoped) every 30-minute run** — for a stable ad set this is redundant Graph API traffic; could be cached with a longer TTL (e.g., re-fetch metadata hourly, insights every 30 min).
- **Two independent webparex rate-limiting implementations** (the app's process-wide queue in `webparex-client.ts`, and the cron's own separate lighter throttle in `sync-zyvor.mjs`) don't share state — under simultaneous load (e.g., a user running "Sync Statuses" while the cron's Stage 5 passbook pull is mid-flight) neither throttle is aware of the other's consumption against the shared webparex account budget. Consolidating into one shared rate-limit state (e.g., a small file-based or shared-memory token bucket both processes read) would remove a currently-invisible collision risk as call volume grows.

### 10.3 What should be refactored before scaling further

1. **Fix the SQLITE_BUSY cron collision first** (§9.1) — cheapest, highest-impact fix (shared lock file across both cron scripts, or enable SQLite WAL mode which allows concurrent readers with a single writer, or route both scripts' writes through the same long-lived process).
2. **Add composite indexes to `ShipmentTrackingEvent`** before it becomes a bottleneck — currently no index beyond the autoincrement PK on a table already 20x larger than its parent `Shipment` table.
3. **Move Shipments/NDR/OFD/Print-Labels tabs to server-side filtered pagination** — the single biggest change needed to keep the Shipping module responsive as Zyvor's order count grows; today's "fetch everything, filter in a `useMemo`" pattern is the module's most scale-sensitive architectural choice.
4. **Brand-scope the webparex credential resolution** (mirror `client.ts`'s `{BRAND}_*` pattern in `webparex-client.ts`) before onboarding any second brand onto Shipmozo's panel — currently a hard architectural assumption that only one brand ever uses this path.
5. **Consolidate the two rate-limiting implementations** (§10.2) into one shared state before Zyvor's own manual-action call volume (Sync Statuses, bulk NDR reattempt, bulk label generation) grows enough to regularly overlap with the cron's passbook pull.
6. **Decide and enforce one deployment mechanism** — remove or clearly mark the unused Docker/systemd artifacts as deprecated so a future operator doesn't deploy against the wrong one.
7. **Clean up dead code identified in §9.8** — low effort, reduces the surface area a future scaling refactor has to reason about (especially `ProductCost.transactionFee`, which looks load-bearing in the UI but silently isn't).

---

*Compiled from a direct, tool-assisted audit of the `/home/gkguest/Towish-dashboard` repository, live PM2/cron/nginx state, and live SQLite row counts, on 2026-08-26. No code was modified during this audit.*
