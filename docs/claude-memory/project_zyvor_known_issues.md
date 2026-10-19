---
name: project-zyvor-known-issues
description: Known fragilities/tech debt in the Zyvor dashboard from the 2026-08-26 blueprint audit — check before touching sync/DB code
metadata: 
  node_type: memory
  type: project
  originSessionId: b5453b48-abdf-44b1-b02b-eca3dfbe1e53
---

From `ZYVOR_BLUEPRINT.md` §9-10 (audited 2026-08-26). Verify still-current before acting since the audit predates the server migration ([[project-zyvor-migration-caveat]]).

**Highest priority, confirmed actively occurring:**
- `scripts/sync-zyvor.mjs` (every 5 min, cron) and `scripts/meta-sync-zyvor.mjs` (every 30 min, cron) write to the same `zyvor.db` file with separate `flock` files that don't prevent cross-script collision — confirmed 1,008 `SQLITE_BUSY: database is locked` crashes in `logs/meta-sync-zyvor.log`. Fix: shared lock file, WAL mode, or a single writer process.
- `getActiveBrand()` (`lib/activeStore.ts`) silently defaults to `"towish"` when the `active_store` cookie is missing — any cron/curl call to an `/api/*` route without the cookie operates on Towish data with no error.

**Structural gaps specific to Zyvor:**
- Meta Ads page hardcodes "Towish · Shukham" subtitle and a binary brand badge (`ad.brand === "towish" ? "Towish" : "Shukham"`) — a Zyvor Meta row renders mislabeled as "Shukham". `hasMetaAds:false` on Zyvor's `StoreInfo` is purely decorative, never gates anything.
- AI Meta Advisor (`lib/metaAdvisor.ts`) queries `mainDb` only by design — can never include Zyvor ad data regardless of what's synced into `zyvor.db`.
- Content Automation has 3 inconsistent brand-inclusion rules across its own surfaces (legacy `[store]` page excludes Zyvor; top-level analyze/generate API includes it; push-shopify/collections exclude it). No single source of truth — check each surface individually before assuming Zyvor support.
- WhatsApp engine is architecturally brand-ready but has zero live rows for Zyvor — no `ZYVOR_WA_*` env vars exist, runs in Mock mode only.

**Other flagged debt:** no composite index on `ShipmentTrackingEvent` (28.7K rows already, pure insert-only); `ResilientClient` DB wrapper papers over an unexplained 2026-08-20 connection-timeout outage rather than a root-caused fix; Shipments/NDR/OFD/Print-Labels tabs load full unpaginated data into client memory; two independent, non-coordinated webparex rate limiters (app process vs. cron script); dead code: `lib/productPrices.ts`, `ProductCost.transactionFee`, `RTO_RETURN_SHIPPING_COST` constant, `/api/bank` route.

RTO detection logic is a common source of confusion: an order counts as RTO **iff** it has an `"Order RTO amount Deducted"` WalletTransaction row in the period — `Shipment.status` is NOT the source of truth (superseded design, blueprint §7.2).
