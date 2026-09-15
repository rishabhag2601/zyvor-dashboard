# Zyvor Voice-Agent Tool API (Sarvam)

Read-only (+ one guarded write) endpoints for an AI voice agent (Sarvam) to call as "tools" during customer phone calls. Scope: **Zyvor only**. All routes live under `/api/voice-agent/...` and are reachable directly from the public internet — the shared secret below is the *only* barrier, so treat `SARVAM_TOOL_SECRET` like a production credential.

## Auth

Every request must carry:

```
X-Sarvam-Secret: <SARVAM_TOOL_SECRET>
```

Missing or wrong → `401 { "ok": false, "error": "Unauthorized" }`. The secret is read from the `SARVAM_TOOL_SECRET` env var only — never hardcoded, never falls back to a default. If the env var itself isn't set, every request is rejected (fail closed).

## Rate limits

Per-endpoint in-memory sliding window (resets on process restart — fine at this scale, single PM2 process). Exceeded → `429 { "ok": false, "error": "Rate limit exceeded, try again shortly" }`.

| Endpoint | Limit |
|---|---|
| `order-lookup` | 120 / min |
| `product-search` | 60 / min |
| `send-product-link` | 60 / min |
| `cancel-order` | 30 / min |
| `call-outcome` | 120 / min |

## Middleware bypass

These routes are excluded from the normal session-cookie auth gate entirely (`middleware.ts`'s matcher, same pattern as `api/ingest` and `api/whatsapp/webhook`) — they never touch `zyvorAccess`'s fail-closed RBAC table, since Sarvam calls carry no browser session/cookie at all. The secret header above is the real gate.

## Speakable formatting

Every value returned is formatted to be read aloud, not a raw DB value:
- Money: `"699 rupees"` (never `₹699` or `699`)
- Dates: `"14 September"` (day + full month, no year, IST)
- Status: a full phrase (`"in transit"`, `"placed and being processed"`), not an internal status key

---

## POST `/api/voice-agent/order-lookup`

Tier 1, read-only. Looks up one order's items, payment, dates, and tracking status.

### Request

```json
{ "order_id": "3071", "phone": "+917903356963" }
```

- `order_id` (required) — Shopify order number, with or without `#` (`"3071"` and `"#3071"` both work).
- `phone` (optional) — if given, the order is only returned if it belongs to this phone (last-10-digits match, tolerant of `+91`/`0` prefixes). Omit only when the caller's identity was already verified upstream.

### Response — found

```json
{
  "ok": true,
  "order_id": "#3060",
  "items": [
    { "name": "Crimson Weave Leatherite Bracelet for Men", "quantity": 1 }
  ],
  "items_summary": "Crimson Weave Leatherite Bracelet for Men",
  "payment_type": "Cash on Delivery",
  "amount_due": "799 rupees",
  "order_date": "14 September",
  "status": "in transit",
  "estimated_delivery": "19 September",
  "tracking_available": true
}
```

*(Real sample response, re-captured 2026-09-15 against live `zyvor.db` order `#3060` after fixing the `Shipment.codAmount` sync gap — see CLAUDE.md Gotchas. Previously `amount_due` returned `"not available"` for every COD order; that was a pre-existing sync bug, not a voice-agent bug, and is now fixed.)*

### Response — not found / wrong phone

```json
{
  "ok": false,
  "reason": "not_found",
  "message": "I couldn't find an order matching those details. Could you double-check the order number?"
}
```

Deliberately the *same* message for "no such order" and "right order, wrong phone" — this prevents a caller from using the response to enumerate valid order numbers. `200 OK` either way (business outcome, not an HTTP error) so the voice agent can always speak the `message` back naturally.

---

## POST `/api/voice-agent/product-search`

Tier 2, read-only. Live Shopify catalog search, in-stock only, max 5 results.

### Request

```json
{ "query": "bracelet" }
```

### Response

```json
{
  "ok": true,
  "results": [
    {
      "name": "Classic Hematite & Wooden Stretch Bracelet",
      "price": "699 rupees",
      "url": "https://zyvor.fashion/products/classic-hemitat-wooden-stretch-bracelet-for-mens"
    },
    {
      "name": "Classic Stretch Hematite and Wooden Bracelet",
      "price": "699 rupees",
      "url": "https://zyvor.fashion/products/classic-hemitat-wooden-stretch-bracelet-for-mens-1"
    },
    {
      "name": "Natural Lava Bead & Wooden Bracelet for Men",
      "price": "699 rupees",
      "url": "https://zyvor.fashion/products/natural-lava-bead-and-wooden-bracelet-for-mens"
    },
    {
      "name": "Bead And Wooden Bracelet For Mens",
      "price": "699 rupees",
      "url": "https://zyvor.fashion/products/bead-and-wooden-bracelet-for-mens"
    },
    {
      "name": "Raw Pyrite Power Bracelet",
      "price": "999 rupees",
      "url": "https://zyvor.fashion/products/raw-pyrite-power-bracelet-✨"
    }
  ]
}
```

*(Real sample response, captured 2026-09-14, live Shopify Admin API call.)* No matches: `{ "ok": true, "results": [], "message": "No in-stock products found matching \"...\"." }`.

---

## POST `/api/voice-agent/send-product-link`

Tier 2, upsell. **Does not place an order** — sends the customer a link so they buy it themselves.

### Request

```json
{ "phone": "+917903356963", "product_url": "https://zyvor.fashion/products/classic-hemitat-wooden-stretch-bracelet-for-mens" }
```

`product_id` (Shopify numeric product id) may be sent instead of `product_url` — the endpoint resolves it to the storefront URL itself.

### Response — real sample, captured 2026-09-14

```json
{
  "ok": true,
  "channel_configured": false,
  "channel": "none",
  "message": "I've noted that down — I'll make sure you get the link.",
  "detail": "No WhatsApp template named \"voice_agent_product_link\" is configured for Zyvor yet, and no SMS provider is wired up in this codebase. Create + approve that template (Settings > WhatsApp) to enable real sends."
}
```

### Current channel status (as of this build)

- **WhatsApp**: Zyvor has live Meta Cloud API credentials configured (`ZYVOR_WA_*`), but **every WhatsApp template on this brand is `status: DRAFT`** — none approved — and there is no template created for this purpose (`voice_agent_product_link`). Business-initiated WhatsApp messages can only use an approved template (can't send arbitrary free text/links), so real sends are blocked purely on template approval, not code.
- **SMS**: no SMS provider is integrated anywhere in this codebase.
- **What happens today**: every call to this endpoint falls into the stub branch — it logs the intent as a `WaMessage` row (`status: "queued"`, visible in the existing WhatsApp message log) and returns `ok: true, channel_configured: false` so the voice agent can still tell the customer something reasonable ("I've noted that down...").
- **To go live**: create a WhatsApp template with key `voice_agent_product_link` (Settings → WhatsApp → Templates), a simple one-variable body like *"Here's the link you asked for: {{1}}"*, submit it, get it Meta-approved. The moment its `status` flips to `APPROVED`, this endpoint automatically starts sending for real — zero code change needed.

---

## POST `/api/voice-agent/cancel-order`

Tier 1, **GUARDED write**. Does **not** hard-cancel. Flags the order for staff to action through the dashboard's existing cancel flow.

### Request

```json
{ "order_id": "3060", "phone": "+917903356963" }
```

Both fields required — phone ownership is always verified (no "skip verification" option, unlike order-lookup).

### What it actually does

1. Verifies the order belongs to the given phone (same match logic as order-lookup; same generic not-found message on mismatch).
2. Sets **2nd Call = "Order Cancel"** on the order (`OrderCall`, `calledBy: "sarvam_voice_agent"`) — the *exact* same field/value a staff member sets manually in the Shipments tab when a customer asks to cancel. This does **not** trigger the real Shimozo/Shopify cancel — that's a separate, explicit action a human takes from the dashboard (`performShimozoCancel`) after seeing this flag. Nothing here can auto-fire it.
3. Prepends (never overwrites) a note to the order's Comments field: `"🎙️ Cancel requested via Sarvam voice agent — <timestamp>, phone verified. Needs staff review/action."` — any existing staff note is preserved below it.
4. Logs the request in `VoiceAgentLog` (who/what/when, reviewable).

### Response — real sample, captured 2026-09-14 (order already `in_transit`)

```json
{
  "ok": true,
  "order_id": "#3060",
  "flagged": true,
  "message": "I've flagged your cancellation request, but this order may have already shipped, so our team will confirm whether it can still be cancelled."
}
```

If the order is still in a cancellable state (`new_order` or `pickup_scheduled`), the message is instead: `"I've flagged your cancellation request — our team will process it shortly."`

---

## POST `/api/voice-agent/call-outcome`

Outcome webhook — Sarvam POSTs this once after every call ends.

### Request

```json
{
  "order_id": "2881",
  "outcome": "confirmed",
  "summary": "Customer confirmed COD order, will be home for delivery.",
  "transcript": "Agent: Hi, calling to confirm your order #2881. Customer: Yes, please deliver."
}
```

- `outcome` must be one of: `confirmed | cancelled | unclear | wrong_person`.
- `summary` required. `transcript` optional.
- No `phone` field — identity is assumed already verified by an earlier `order-lookup` call in the same conversation.

### Outcome mapping

The dashboard's call-confirmation system only has 3 values (`OrderCall.outcome`: `ORDER_CONFIRMED | ORDER_CANCEL | NOT_REACHABLE` — see `app/[store]/shipping/page.tsx`'s `CALL_OUTCOMES`). There's no independent "COD Confirmed" write path anywhere in this app — that field is derived from a Shopify tag GoKwik's own WhatsApp flow sets, never written by this codebase. So "confirmed via a call" already *is* exactly what `ORDER_CONFIRMED` means, and this webhook slots into that same field:

| Sarvam `outcome` | Written as |
|---|---|
| `confirmed` | `ORDER_CONFIRMED` |
| `cancelled` | `ORDER_CANCEL` |
| `unclear` | `NOT_REACHABLE` |
| `wrong_person` | `NOT_REACHABLE` |

The original 4-way value, plus `summary`/`transcript` in full, is preserved regardless in `VoiceAgentLog` — the collapse above only affects which dashboard badge lights up.

Fills **1st Call** if it's still blank; otherwise writes/overwrites **2nd Call** (same "latest call wins" semantics as the manual call-logging route).

### Response — real sample, captured 2026-09-14

```json
{
  "ok": true,
  "order_id": "#2881",
  "call_number_set": 1,
  "outcome_recorded": "ORDER_CONFIRMED"
}
```

### Response — order not found

```json
{ "ok": false, "reason": "not_found", "message": "No order found with that order_id." }
```

---

## Audit trail

Every invocation of every endpoint above writes one row to `VoiceAgentLog` (brand, endpoint, order id, phone, outcome/summary/transcript where applicable, raw request body, success/failure) — append-only, never blocks the actual response if logging itself fails. Useful both for reviewing `cancel-order`/`call-outcome` actions and for spotting abuse (e.g. the same order number being probed with different phone numbers).
