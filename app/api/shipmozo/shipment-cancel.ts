// Real Shimozo shipment cancel — destructive, irreversible against the
// courier panel. Confirmed live 2026-08-18: POST /customer/order/cancelling
// takes webparex's internal numeric `id` (NOT order_id/AWB/order name —
// same internal id the label endpoint uses, see print-labels.ts).
//
// cancel_channel_order controls whether the linked Shopify order also gets
// cancelled (Shimozo is already connected to the Shopify channel, so this
// is one call, no separate Shopify API needed):
// - false (default, Actions-menu "Cancel Order"): shipment only. GoKwik
//   handles Shopify-side cancellation separately when the CUSTOMER cancels
//   via WhatsApp — this path must stay false so it doesn't step on that.
// - true (2nd Call → Order Cancel, added 2026-08-19): also cancels the
//   Shopify order. High-risk non-responders who never reply to GoKwik and
//   get manually cancelled after 2 failed calls are NOT covered by GoKwik's
//   flow, so their Shopify order would otherwise stay open forever — this
//   closes both sides in one call. Safe no-op for Custom-channel orders
//   (55063SM..., no linked Shopify order) — nothing to cancel channel-side.
import { WEBPAREX_BASE, getWebparexToken, webparexFetch, WEBPAREX_PRIORITY } from "./webparex-client";

const WEBPAREX_CANCEL_ENDPOINT = "/customer/order/cancelling";

interface WebparexCancelResponse {
  result?: string;
  status?: string;
  message?: string;
  data?: unknown;
}

export async function cancelShimozoOrder({ shimozoInternalId, cancelChannelOrder = false }: { shimozoInternalId: number; cancelChannelOrder?: boolean }): Promise<{ ok: boolean; message: string }> {
  const token = await getWebparexToken();
  const resp = await webparexFetch<WebparexCancelResponse>(
    `${WEBPAREX_BASE}${WEBPAREX_CANCEL_ENDPOINT}?from=WEB`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: shimozoInternalId, cancel_channel_order: cancelChannelOrder }),
    },
    token,
    { priority: WEBPAREX_PRIORITY.HIGH }
  );
  console.log(`[shipmozo cancel] id=${shimozoInternalId} cancel_channel_order=${cancelChannelOrder} ->`, JSON.stringify(resp));
  const ok = resp.result === "1";
  return { ok, message: resp.message ?? (ok ? "Cancelled" : "Cancel failed — no error message returned") };
}
