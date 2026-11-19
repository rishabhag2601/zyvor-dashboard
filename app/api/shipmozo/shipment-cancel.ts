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
import { getDb } from "@/lib/db";
import type { StoreId } from "@/lib/stores";
import { isShipmozoConfigured } from "./client";
import { resolveShimozoInternalId } from "./order-management";
import { isStoreLive, STORE_NOT_LIVE_MESSAGE } from "@/lib/storeStatus";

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

const CANCELLABLE_STATUSES = new Set(["new_order", "pickup_scheduled"]);

export interface CancelShipmentResult {
  httpStatus: number;
  body: { ok: boolean; error?: string; status?: string; message?: string; cancelChannelOrder?: boolean };
}

// Full DB-lookup + validation + real-Shimozo-call + audit-log orchestration,
// extracted from app/api/shipmozo/shipments/cancel/route.ts (2026-09-14) so
// the voice-agent cancel-order endpoint (app/api/voice-agent/cancel-order)
// can trigger the SAME real, irreversible cancel path server-to-server —
// that route requires a zyvor session cookie via getActiveBrand(), which
// Sarvam's calls never carry, so it can't be hit over HTTP. brand is passed
// explicitly here instead of resolved from a cookie; every other piece
// (isShipmozoConfigured, resolveShimozoInternalId, cancelShimozoOrder) was
// already brand-explicit, so this was a pure extraction, no behavior change
// for the existing route.
export async function cancelShipmentForBrand(
  brand: StoreId,
  shipmentId: number,
  cancelChannelOrder: boolean
): Promise<CancelShipmentResult> {
  // Go-live guard: no real cancel for a store that isn't LIVE.
  if (!(await isStoreLive(brand))) {
    return { httpStatus: 403, body: { ok: false, error: STORE_NOT_LIVE_MESSAGE, status: "STORE_NOT_LIVE" } };
  }
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return { httpStatus: 503, body: { ok: false, error: "not_configured" } };
  }
  if (!shipmentId) return { httpStatus: 400, body: { ok: false, error: "shipmentId required" } };

  const shipment = await db.shipment.findUnique({ where: { id: shipmentId } });
  if (!shipment || shipment.brand !== brand) {
    return { httpStatus: 404, body: { ok: false, error: "Shipment not found" } };
  }
  if (!CANCELLABLE_STATUSES.has(shipment.status)) {
    return { httpStatus: 409, body: { ok: false, error: `Order is "${shipment.status}" — only new / pickup-scheduled orders can be cancelled.` } };
  }

  let shimozoInternalId: number | null;
  try {
    shimozoInternalId = await resolveShimozoInternalId(db, shipment);
  } catch (err) {
    return { httpStatus: 502, body: { ok: false, error: err instanceof Error ? err.message : String(err) } };
  }
  if (!shimozoInternalId) {
    return { httpStatus: 400, body: { ok: false, error: "Could not resolve this order's Shimozo internal id — a targeted panel lookup found no match. It may never have been pushed to Shimozo." } };
  }

  try {
    const result = await cancelShimozoOrder({ shimozoInternalId, cancelChannelOrder });
    await db.shipmentCancelLog.create({
      data: {
        brand, shipmentId: shipment.id, orderName: shipment.shopifyOrderName, shimozoId: shipment.orderId,
        status: result.ok ? "SUCCESS" : "FAILED",
        responseNote: `${cancelChannelOrder ? "[shipment+Shopify] " : "[shipment only] "}${result.message}`,
      },
    });
    if (!result.ok) {
      return { httpStatus: 502, body: { ok: false, error: result.message } };
    }
    const updated = await db.shipment.update({
      where: { id: shipment.id },
      data: { status: "cancelled", statusUpdatedAt: new Date(), lastSynced: new Date() },
    });
    return { httpStatus: 200, body: { ok: true, status: updated.status, message: result.message, cancelChannelOrder } };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db.shipmentCancelLog.create({
      data: { brand, shipmentId: shipment.id, orderName: shipment.shopifyOrderName, shimozoId: shipment.orderId, status: "FAILED", responseNote: message },
    });
    return { httpStatus: 502, body: { ok: false, error: message } };
  }
}
