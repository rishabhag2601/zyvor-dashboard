# WhatsApp Engagement Engine — Feature Overview

**Status:** All 5 build phases complete, mock-tested (TypeScript clean). Live send verified with Meta. One blocker remaining before full go-live (business number pending Meta connection + WABA billing). See "Go-Live Status" below.

**Branch:** `feat/whatsapp-engine` (commit `1cd0544`) — includes the WhatsApp feature plus the multi-store refactor it depends on.

---

## 1. What it is

A WhatsApp marketing/engagement automation engine — same class as **GoKwik Engage / Wati / Interakt**. Lives at `/[store]/whatsapp` in the dashboard. Built Shukham-first; rolls out to every store automatically via the existing per-store `brand` scoping (multi-store SaaS).

### Core capabilities
- **Order lifecycle notifications** (transactional): order confirmed, COD confirmation with RTO-prevention buttons, payment received, cancelled, shipped + tracking, out for delivery, delivered, RTO / delivery-failed.
- **Abandoned cart recovery** — timed reminder with discount code + one-click checkout link.
- **Broadcast campaigns** — send a template to a customer segment.
- **Template registry** — 9 default templates, editable per store, synced to WhatsApp for approval.
- **Per-store automation rules** — each trigger has an enable toggle + optional delay.
- **Delivery / read analytics** — via WhatsApp webhook (sent → delivered → read → failed).
- **Opt-out / STOP** handling — marketing messages gated on opt-in.

---

## 2. Architecture

### Provider
- Official **Meta WhatsApp Business Cloud API**, behind a pluggable `WaSender` interface (`MetaCloudSender` for real sends, `MockSender` for testing). A BSP swap is possible later with no call-site changes.
- Per-store WABA credentials live in settings keyed by brand: `{brand}:wa_phone_id`, `wa_token`, `wa_waba_id`, `wa_app_secret`, verify token.
- **Mock → Live is a config flip, no code change** — paste creds into the Settings tab and real sends switch on.

### Data source
- **Shopify only.** No Bigship, no third-party tracking. All order/fulfillment/tracking data comes from Shopify webhooks (`orders/*`, `fulfillments/create|update`) which carry tracking number, URL, and carrier.

### Durable event queue
- `WaEvent` table is a durable queue for delayed/scheduled sends (delayed automations, abandoned-cart timers). `dedupeKey` prevents double-firing. A cron worker (`wa-worker.mjs`) drains due events.

---

## 3. Code map

### `lib/whatsapp/`
| File | Purpose |
|------|---------|
| `types.ts` | Trigger, WaButton, WaVar types |
| `phone.ts` | E.164 normalization (+91 India default) |
| `config.ts` | `getWaConfig` / `saveWaSettings`, `WA_SETTING_KEYS` |
| `sender.ts` | `WaSender` interface, `MetaCloudSender` + `MockSender` |
| `send.ts` | `sendTemplate` + opt-out gate + `renderPreview` |
| `templates.ts` | `DEFAULT_TEMPLATES` (9), `TEMPLATE_BY_KEY`, `isMarketing` |
| `seed.ts` | `ensureWaDefaults` — seeds per-store templates + automations |
| `shopify.ts` | Payload parse, `isCOD`, phone/name/money extraction, trigger maps |
| `process.ts` | `enqueueEvent` / `enqueueCartRecovery` / `cancelEventsByPrefix` / `processDueEvents` / `processEvent` |
| `segments.ts` | Segment resolution for campaigns |
| `campaign.ts` | `sendCampaign` |

### `app/api/whatsapp/`
`settings`, `automations`, `templates`, `messages`, `overview`, `test-send`, `contacts`, `campaigns`, `campaigns/send`, `webhook/shopify`, `webhook/meta`.

- Webhook routes are **public + HMAC-verified** (middleware matcher excludes `api/whatsapp/webhook`).

### UI
- `app/[store]/whatsapp/page.tsx` — tabs: **Overview / Automations / Campaigns / Templates / Contacts / Logs / Settings**. Sidebar link added.

### Scripts
| Script | Purpose |
|--------|---------|
| `scripts/migrate-whatsapp.mjs` | Idempotent table creation (libsql `CREATE TABLE IF NOT EXISTS`). Already run. |
| `scripts/wa-worker.mjs` | Cron worker, drains delayed events via `npx tsx`. Not yet in cron. |
| `scripts/register-shopify-webhooks.mjs` | Run once, after creds exist. |

---

## 4. Database models (Prisma / libsql)

All tables carry a `brand` column for multi-store scoping.

- **WaContact** — `brand+phone` unique; opt-in/opt-out state, tags, lastOrderAt.
- **WaTemplate** — `brand+key` unique; internal `key` + Meta-approved `metaName`, category, status (DRAFT/PENDING/APPROVED/REJECTED), header/body/footer/buttons/variables as JSON.
- **WaAutomation** — `brand+trigger` unique; maps a lifecycle trigger to a template, enable toggle, `delayMinutes`, per-trigger config JSON.
- **WaMessage** — every send/receipt; the delivery log + analytics source of truth. Status: queued/sent/delivered/read/failed.
- **WaCampaign** — broadcast to a segment; status draft/scheduled/sending/sent/failed, counters.
- **WaEvent** — durable delayed-send queue; `brand+dedupeKey` unique, `runAt`, payload snapshot, attempts.
- **Order** extended with phone/email/checkoutId.

Schema workflow in this repo: edit `schema.prisma` → idempotent `scripts/migrate-*.mjs` → `prisma generate`. No `prisma migrate` / DATABASE_URL.

---

## 5. Templates (9 defaults)

| Key | Title | Category | Buttons |
|-----|-------|----------|---------|
| `order_confirmed` | Order confirmed | UTILITY | View order (URL) |
| `cod_confirmation` | COD confirmation (RTO prevention) | UTILITY | ✅ Confirm / ❌ Cancel (quick reply) |
| `order_paid` | Payment received | UTILITY | View order (URL) |
| `order_cancelled` | Order cancelled | UTILITY | — |
| `order_shipped` | Order shipped (with tracking) | UTILITY | Track shipment (URL) |
| `out_for_delivery` | Out for delivery | UTILITY | Track shipment (URL) |
| `order_delivered` | Order delivered | UTILITY | — |
| `order_rto` | Delivery failed / returning | UTILITY | — |
| `abandoned_cart` | Abandoned cart recovery | MARKETING | Complete order (URL) |

- Templates use `{{1}}`, `{{2}}` … tokens aligned with an ordered variable list. `{{brand}}`, `{{domain}}`, `{{tracking_url}}`, `{{checkout_url}}` resolve at send time.
- **UTILITY** = transactional, always allowed. **MARKETING** = requires opt-in, rate-limitable.

---

## 6. How order automations fire

1. Shopify sends a webhook (`orders/create`, `orders/paid`, `orders/cancelled`, `fulfillments/create|update`) to `/api/whatsapp/webhook/shopify` (HMAC-verified).
2. `shopify.ts` maps shop domain → brand, extracts phone/name/total, detects COD, and derives the trigger.
   - Fulfillment `shipment_status` maps: `out_for_delivery` → out-for-delivery, `delivered` → delivered, `failure`/`attempted_delivery` → RTO, others → no message.
3. If the store's automation for that trigger is **enabled**, an event is enqueued (`WaEvent`) with the payload snapshot and any `delayMinutes`.
4. `wa-worker.mjs` (cron) drains due events, renders the template, and sends via `WaSender`.
5. Meta delivery/read receipts hit `/api/whatsapp/webhook/meta` → update `WaMessage` status for analytics.

Abandoned cart: a checkout event enqueues a delayed recovery; if the order later completes, `cancelEventsByPrefix` cancels the pending reminder.

---

## 7. Go-Live status (as of 2026-07-15)

**Done:**
- Creds saved in DB (mode LIVE), token valid.
- Verified live send works — sent `hello_world` to +91 70803 77454 (200 accepted).
- Business number +91 87966 07454 added to WABA; new Phone number ID `1125315517341255`; display name "Shukham.com" approved.
- HTTPS live on `api.shukham.com` (Let's Encrypt via certbot, auto-renew).

**Blockers / remaining:**
- Business number still `DISCONNECTED` / `ON_PREMISE` / `NOT_VERIFIED` — pending Meta SMB connection ("under review"). Must connect via **WhatsApp Manager UI**, not API (`/register` endpoint blocked for SMB businesses). 2-step PIN chosen: `246813`.
- WABA billing still **PENDING**.
- Our 9 app templates **not yet submitted** to Meta for approval (WABA only has Meta demo templates so far).

**Next steps once number is CONNECTED:**
1. Submit the 9 templates for WA approval; sync `metaName` + `APPROVED` status into `WaTemplate` rows.
2. Configure Meta webhook: `https://api.shukham.com/api/whatsapp/webhook/meta`.
3. Register Shopify webhooks (`register-shopify-webhooks.mjs`).
4. Add `wa-worker.mjs` to cron.
5. Swap Phone number ID `1125315517341255` into settings (replacing the old sandbox test number).

**Future enhancement:** COD button reply → Shopify order action (confirm/cancel) is not yet wired.

---

## 8. Deployment

- **One server.** Instance `i-05c91e051cd55367a`. Elastic IP `15.206.7.135`; `api.shukham.com` DNS A → same box.
- Dashboard: `https://api.shukham.com/`.
- App served by `next start` via systemd `towish-dashboard` (not hot-reload — needs `npm run build` + `sudo systemctl restart towish-dashboard` to reflect changes).
- nginx: `/etc/nginx/sites-enabled/towish`, 80 → 301 → 443 ssl.
- Webhook URLs ready: `https://api.shukham.com/api/whatsapp/webhook/{meta,shopify}`.
- Code committed on branch `feat/whatsapp-engine` — **not yet pushed** (dev box has no GitHub auth; push manually from the box).
