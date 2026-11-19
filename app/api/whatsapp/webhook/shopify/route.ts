import { NextRequest, NextResponse, after } from "next/server";
import crypto from "node:crypto";
import { type StoreId, requireStoreInfo } from "@/lib/stores";
import {
  brandFromShopDomain,
  buildCartVars,
  buildOrderVars,
  customerName,
  isCOD,
  pickPhone,
  shipmentTrigger,
  type ShopCheckoutPayload,
  type ShopOrderPayload,
} from "@/lib/whatsapp/shopify";
import { cancelCartRecoveryForPhone, cancelEventsByPrefix, enqueueCartRecovery, enqueueEvent, type EventData } from "@/lib/whatsapp/process";
import { getDb } from "@/lib/db";
import type { Trigger } from "@/lib/whatsapp/types";
import { handleOrderCancelled, handleOrderCreated, handleOrderPaid, type XOrderPayload } from "@/lib/xAds/capi";

export const runtime = "nodejs";

// Shopify signs webhooks with the app's secret. Resolve per-brand:
// {BRAND}_SHOPIFY_WEBHOOK_SECRET → {BRAND}_SHOPIFY_CLIENT_SECRET → legacy.
function webhookSecret(brand: StoreId): string {
  const p = brand.toUpperCase();
  return (
    process.env[`${p}_SHOPIFY_WEBHOOK_SECRET`] ||
    process.env[`${p}_SHOPIFY_CLIENT_SECRET`] ||
    (brand === "towish" ? process.env.SHOPIFY_CLIENT_SECRET || process.env.SHOPIFY_WEBHOOK_SECRET || "" : "") ||
    ""
  );
}

function verifyHmac(raw: string, hmacHeader: string, secret: string): boolean {
  if (!secret || !hmacHeader) return false;
  const digest = crypto.createHmac("sha256", secret).update(raw, "utf8").digest("base64");
  try {
    return crypto.timingSafeEqual(Buffer.from(digest), Buffer.from(hmacHeader));
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  const shopDomain = req.headers.get("x-shopify-shop-domain") ?? "";
  const topic = req.headers.get("x-shopify-topic") ?? "";
  const hmac = req.headers.get("x-shopify-hmac-sha256") ?? "";

  const brand = brandFromShopDomain(shopDomain);
  if (!brand) return NextResponse.json({ error: "unknown shop" }, { status: 202 });

  const raw = await req.text();
  if (!verifyHmac(raw, hmac, webhookSecret(brand))) {
    return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "bad json" }, { status: 400 });
  }

  // Always 200 quickly; enqueue does the work. Never let a handler error retry
  // a send — dedupe protects us but we don't want Shopify hammering either.
  try {
    await handle(brand, topic, payload);
  } catch (e) {
    console.error("[wa webhook]", topic, e);
  }
  // X Conversions API runs after the response, so a slow or failing X never
  // delays or fails Shopify's delivery. Each handler catches its own errors.
  const xOrder = payload as XOrderPayload;
  if (topic === "orders/create") after(() => handleOrderCreated(brand, xOrder));
  else if (topic === "orders/paid") after(() => handleOrderPaid(brand, xOrder));
  else if (topic === "orders/cancelled") after(() => handleOrderCancelled(brand, xOrder));
  return NextResponse.json({ ok: true });
}

// Build the send-ready snapshot from an order payload for a given trigger.
function orderData(p: ShopOrderPayload, trigger: Trigger, fulfillment?: Parameters<typeof buildOrderVars>[2]): EventData | null {
  const phone = pickPhone(p);
  if (!phone) return null;
  const { bodyVars, buttonUrl } = buildOrderVars(trigger, p, fulfillment);
  return { phone, name: customerName(p.customer), email: p.email ?? undefined, orderName: p.name, bodyVars, buttonUrl };
}

// A fulfillment webhook payload → the order-ish shape buildOrderVars expects.
interface FulfillmentPayload {
  id: number; order_id: number; name?: string; email?: string | null; shipment_status?: string | null;
  tracking_number?: string | null; tracking_url?: string | null; tracking_company?: string | null;
  destination?: { first_name?: string; last_name?: string; phone?: string | null };
  line_items?: { title: string; quantity: number }[];
}
function fulfillmentToOrder(f: FulfillmentPayload): ShopOrderPayload {
  return {
    id: f.order_id,
    name: (f.name ?? "").replace(/\.\d+$/, "") || `#${f.order_id}`,
    email: f.email,
    phone: f.destination?.phone,
    customer: { first_name: f.destination?.first_name, last_name: f.destination?.last_name, phone: f.destination?.phone },
    shipping_address: { phone: f.destination?.phone },
    line_items: f.line_items,
  };
}

async function handle(brand: StoreId, topic: string, payload: unknown): Promise<void> {
  switch (topic) {
    case "orders/create": {
      const p = payload as ShopOrderPayload;
      const trigger: Trigger = isCOD(p) ? "cod_confirmation" : "order_confirmed";
      const data = orderData(p, trigger);
      if (data) await enqueueEvent(brand, trigger, `confirm:${p.id}`, data);
      // Order placed → cancel the whole abandoned-cart recovery sequence.
      if (p.checkout_token) await cancelEventsByPrefix(brand, `cart:${p.checkout_token}`);
      await cancelCartRecoveryForPhone(brand, pickPhone(p));
      break;
    }
    case "orders/paid": {
      const p = payload as ShopOrderPayload;
      // A prepaid order is paid at checkout: orders/create and orders/paid
      // arrive together (in either order) and its "order confirmed" message
      // already covers the payment. Only a later payment (COD collected)
      // gets "payment received".
      if (p.created_at && Date.now() - new Date(p.created_at).getTime() < 30 * 60_000) break;
      const data = orderData(p, "order_paid");
      if (data) await enqueueEvent(brand, "order_paid", `paid:${p.id}`, data);
      break;
    }
    case "orders/cancelled": {
      const p = payload as ShopOrderPayload;
      const data = orderData(p, "order_cancelled");
      if (data) await enqueueEvent(brand, "order_cancelled", `cancel:${p.id}`, data);
      break;
    }
    case "orders/fulfilled": {
      const p = payload as ShopOrderPayload;
      const f = p.fulfillments?.[0];
      const data = orderData(p, "order_shipped", f);
      if (data) await enqueueEvent(brand, "order_shipped", `ship:${p.id}`, data);
      break;
    }
    case "fulfillments/create": {
      const f = payload as FulfillmentPayload;
      const p = fulfillmentToOrder(f);
      const data = orderData(p, "order_shipped", f as unknown as Parameters<typeof buildOrderVars>[2]);
      if (data) await enqueueEvent(brand, "order_shipped", `ship:${f.order_id}`, data);
      break;
    }
    case "fulfillments/update": {
      const f = payload as FulfillmentPayload;
      const trigger = shipmentTrigger(f.shipment_status);
      if (!trigger) break;
      const p = fulfillmentToOrder(f);
      const data = orderData(p, trigger, f as unknown as Parameters<typeof buildOrderVars>[2]);
      if (data) await enqueueEvent(brand, trigger, `${trigger}:${f.id}`, data);
      break;
    }
    case "checkouts/create":
    case "checkouts/update": {
      const p = payload as ShopCheckoutPayload;
      const phone = pickPhone(p);
      if (!phone || !p.token) break;
      const auto = await getDb(brand).waAutomation.findUnique({ where: { brand_trigger: { brand, trigger: "abandoned_cart" } } });
      const cfg = JSON.parse(auto?.config || "{}");
      const code: string = cfg.steps?.[0]?.discountCode ?? cfg.discountCode ?? "";
      const { bodyVars, buttonUrl } = buildCartVars(p, code, requireStoreInfo(brand).domain);
      await enqueueCartRecovery(brand, p.token, {
        phone, name: customerName(p.customer), email: p.email ?? undefined, bodyVars, buttonUrl,
      });
      break;
    }
    default:
      break;
  }
}
