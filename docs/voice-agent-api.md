# Zyvor Voice-Agent Tool API (Sarvam)

Endpoints for an AI voice agent (Sarvam) to call as "tools" during customer phone calls, plus the Instant Outbound result webhook and call-trigger function. Scope: **Zyvor only**. All routes live under `/api/voice-agent/...` and are reachable directly from the public internet — the secrets below are the *only* barrier, so treat both like production credentials.

## Auth

Every tool endpoint (`order-lookup`, `product-search`, `send-product-link`, `cancel-order`, `call-outcome`) must carry:

```
X-Sarvam-Secret: <SARVAM_TOOL_SECRET>
```

Missing or wrong → `401 { "ok": false, "error": "Unauthorized" }`. The secret is read from the `SARVAM_TOOL_SECRET` env var only — never hardcoded, never falls back to a default. If the env var itself isn't set, every request is rejected (fail closed).

**`sarvam-webhook` is different** — Sarvam's Instant Outbound webhook payload has no custom-header support, so it's authenticated via a `?secret=` query param against `SARVAM_WEBHOOK_SECRET` instead. See that endpoint's own section below.

## Rate limits

Per-endpoint in-memory sliding window (resets on process restart — fine at this scale, single PM2 process). Exceeded → `429 { "ok": false, "error": "Rate limit exceeded, try again shortly" }`.

| Endpoint | Limit |
|---|---|
| `order-lookup` | 120 / min |
| `product-search` | 60 / min |
| `send-product-link` | 60 / min |
| `cancel-order` | 30 / min |
| `call-outcome` | 120 / min |
| `sarvam-webhook` | 60 / min |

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

Outcome webhook — the on_end `push_call_outcome` tool POSTs this once after a call ends. **Being superseded by `/api/voice-agent/sarvam-webhook` below** (Instant Outbound's own result webhook, which gets a real `not_reachable` signal from call status instead of relying on the agent to self-report it) — kept live during the transition since `push_call_outcome`'s registration status on Sarvam's side is currently ambiguous (see CLAUDE.md). Both routes share the exact same escalation logic via `lib/voiceAgent/callOutcome.ts`.

### Request

```json
{
  "order_id": "2881",
  "outcome": "confirmed",
  "summary": "Customer confirmed COD order, will be home for delivery.",
  "transcript": "Agent: Hi, calling to confirm your order #2881. Customer: Yes, please deliver."
}
```

- `outcome` must be one of: `confirmed | cancelled | unclear | wrong_person | not_reachable`.
- `summary` required. `transcript` optional.
- No `phone` field — identity is assumed already verified by an earlier `order-lookup` call in the same conversation.

### Outcome mapping

The dashboard's call-confirmation system only has 3 values (`OrderCall.outcome`: `ORDER_CONFIRMED | ORDER_CANCEL | NOT_REACHABLE` — see `app/[store]/shipping/page.tsx`'s `CALL_OUTCOMES`). There's no independent "COD Confirmed" write path anywhere in this app — that field is derived from a Shopify tag GoKwik's own WhatsApp flow sets, never written by this codebase. So "confirmed via a call" already *is* exactly what `ORDER_CONFIRMED` means, and this webhook slots into that same field:

| Raw `outcome` | Written as |
|---|---|
| `confirmed` | `ORDER_CONFIRMED` |
| `cancelled` | `ORDER_CANCEL` |
| `unclear` | `NOT_REACHABLE` |
| `wrong_person` | `NOT_REACHABLE` |
| `not_reachable` | `NOT_REACHABLE` |

The original raw value, plus `summary`/`transcript` in full, is preserved regardless in `VoiceAgentLog` — the collapse above only affects which dashboard badge lights up.

Fills **1st Call** if it's still blank; otherwise writes/overwrites **2nd Call** (same "latest call wins" semantics as the manual call-logging route).

### Cancel-escalation rule

A flat "`outcome: "cancelled"` → cancel the order" would be wrong — the real rule (shared with `sarvam-webhook`, implemented once in `lib/voiceAgent/callOutcome.ts`):

- **1st call, cancelled** → flag only (`OrderComment` note + `needs_manual_review: true`), never auto-cancels.
- **2nd call, cancelled, AND the 1st call's raw outcome was literally `not_reachable`** → auto-cancels for real, via the same `cancelShipmentForBrand()` path the dashboard's own manual cancel button uses (`cancel_channel_order: true`, so it closes the Shopify order too — see `app/api/shipmozo/shipment-cancel.ts`).
- **Any other cancelled case** (2nd call following a `confirmed`/`unclear`/`wrong_person` 1st call, or an unmodeled 3rd+ attempt) → flag only.

### Response — real sample, captured 2026-09-14

```json
{
  "ok": true,
  "order_id": "#2881",
  "call_number_set": 1,
  "outcome_recorded": "ORDER_CONFIRMED",
  "auto_cancelled": false,
  "needs_manual_review": false
}
```

`auto_cancel_error` is present (string) only when an auto-cancel was attempted and failed.

### Response — order not found

```json
{ "ok": false, "reason": "not_found", "message": "No order found with that order_id." }
```

---

## POST `/api/voice-agent/sarvam-webhook`

Result webhook for Sarvam's **Instant Outbound API** — not a tool the agent calls mid-conversation, but the callback Sarvam POSTs to a URL *we* generate and hand it at call-trigger time (`lib/voiceAgent/triggerCall.ts`), once per call attempt, after it ends. This is the replacement for `call-outcome` above and for the manual-CSV campaign flow (unreliable variable injection — see CLAUDE.md). One webhook now carries both signals that used to be separate: whether the call even connected, and — if it did — what the customer said.

### Auth — different from every other endpoint on this page

Sarvam's webhook payload schema has no custom-header support, so this route can't use `X-Sarvam-Secret`. Instead it's checked via a `?secret=` query param on the URL we ourselves embed in `webhook_config.url` when triggering the call (`SARVAM_WEBHOOK_SECRET` env var, `lib/voiceAgent/security.ts`'s `checkSarvamWebhookSecret`). Missing/wrong secret → same `401` shape as every other endpoint.

### Request (Sarvam → us)

Real shape per [Sarvam's webhook-payload docs](https://docs.sarvam.ai/api-reference/instant-outbound/webhook-payload):

```json
{
  "attempt_id": "...",
  "status": "connected",
  "interaction_id": "...",
  "failure_reason": null,
  "final_agent_variables": { "order_confirmation_status": "confirmed", "call_summary": "Customer confirmed the order.", "gender": "female" },
  "interaction_transcript": [
    { "role": "agent", "en_text": "Hi, calling to confirm your order..." },
    { "role": "user", "en_text": "Yes, please deliver." }
  ],
  "webhook_config": { "url": "...", "metadata": { "order_id": "#2881", "call_attempt": 1 } }
}
```

- `order_id` is read from `webhook_config.metadata.order_id` — the exact metadata we set when triggering the call, echoed back by Sarvam. Missing → `400`.
- `metadata.call_attempt` is informational only (logging); the actual 1st-vs-2nd-call slot is always recomputed from live `OrderCall` state (same as `call-outcome`), never trusted from the caller.

### Outcome derivation

- **`status !== "connected"`** (`no_answer` / `busy` / `failed`) → raw outcome `not_reachable`. This is the real dialer-level signal the cancel-escalation rule needed and never had before — previously `not_reachable` only ever came from the agent's own self-report.
- **`status === "connected"`** → reads `final_agent_variables.order_confirmation_status` (an agent-prompt-defined variable, same 4 conversational values `call-outcome`'s `outcome` used: `confirmed | cancelled | unclear | wrong_person`). Unrecognized or missing while connected → defaults to `unclear` (flags for manual review, never guesses `confirmed`/`cancelled`) and records why in `VoiceAgentLog.errorNote` — never silently dropped.
- Same escalation rule, same `OrderCall`/`OrderComment` writes as `call-outcome` (`lib/voiceAgent/callOutcome.ts`, `source: "sarvam_instant_outbound"`).
- `interaction_transcript` is flattened to `"role: text"` lines and stored in `VoiceAgentLog.transcript` — unlike `push_call_outcome`, Instant Outbound's webhook actually carries one. `interaction_id` is stored in the new `VoiceAgentLog.interactionId` column for pulling the full recording later via Sarvam's Analytics API if ever needed.
- `VoiceAgentLog.summary`: on a **connected** call, `final_agent_variables.call_summary` (confirmed live 2026-09-15, alongside `order_confirmation_status`/`gender` — neither of the other two currently used). On a `no_answer`/`busy`/`failed` call (no conversation to summarize), `failure_reason` instead.

### Response

Same shape as `call-outcome`'s success response (`ok`, `order_id`, `call_number_set`, `outcome_recorded`, `auto_cancelled`, `needs_manual_review`, optional `auto_cancel_error`).

---

## Instant Outbound call trigger (internal, not an HTTP endpoint)

`lib/voiceAgent/triggerZyvorCall(orderIdRaw)` — not exposed as a route yet, meant to be called server-side by the dashboard's future "Call to Confirm" button / New Orders bulk-call queue (see CLAUDE.md TODO). Nothing in this codebase invokes it automatically as of this build.

- Pulls the order's real `customerName`/`name`/first line-item title from `zyvor.db` and sends them as `app_config.agent_variables.customer_name`/`order_id`/`item_name` — the reliable replacement for the manual-CSV flow that sent these empty on a real test call.
- Derives `call_attempt` (1 or 2) from the same live `OrderCall` state the escalation rule reads — refuses to place a 3rd call if both slots are already filled.
- Converts the order's phone to E.164 (`+91` + last 10 digits, India-only brand) for `user_config.user_phone_number`.
- Builds `webhook_config.url` as `{APP_URL or https://tech.zyvor.fashion}/api/voice-agent/sarvam-webhook?secret={SARVAM_WEBHOOK_SECRET}`.
- Requires `SARVAM_API_KEY`, `SARVAM_ORG_ID`, `SARVAM_WORKSPACE_ID`, `SARVAM_APP_ID`, `SARVAM_APP_VERSION`, `SARVAM_CONNECTION_ID`, `SARVAM_WEBHOOK_SECRET` all set — returns a descriptive `{ ok: false, error }` (never throws) if any are missing, so a caller can surface a clean message instead of a stack trace.
- Returns `{ ok: true, attemptId, callAttempt }` on success (Sarvam's create-call response is just `{ attempt_id }`), or `{ ok: false, error }` including Sarvam's raw error body on a non-200/missing-`attempt_id` response.
- **Verified live 2026-09-15** with two real calls to order `#3107` — draft `SARVAM_APP_VERSION=2` confirmed callable (no rejection from Sarvam), both a `busy` and a `connected` result round-tripped correctly through `sarvam-webhook`, transcript + `interaction_id` both confirmed arriving. See CLAUDE.md's Sarvam platform status for full results.

---

## Audit trail

Every invocation of every endpoint above writes one row to `VoiceAgentLog` (brand, endpoint, order id, phone, outcome/summary/transcript where applicable, raw request body, success/failure) — append-only, never blocks the actual response if logging itself fails. Useful both for reviewing `cancel-order`/`call-outcome` actions and for spotting abuse (e.g. the same order number being probed with different phone numbers).
