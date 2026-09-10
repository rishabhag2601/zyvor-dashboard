import { STORES, STORE_IDS, type StoreId } from "../stores";
import type { Trigger } from "./types";

// Resolve a Shopify shop domain (from the X-Shopify-Shop-Domain header) to a
// store id. Matches against each store's env-configured myshopify domain and
// its public domain in the registry.
export function brandFromShopDomain(shopDomain: string): StoreId | null {
  const d = shopDomain.toLowerCase();
  for (const id of STORE_IDS) {
    const envDomain = (process.env[`${id.toUpperCase()}_SHOPIFY_STORE`] || "").toLowerCase();
    if (envDomain && d === envDomain) return id;
    if (d === STORES[id].domain.toLowerCase()) return id;
    // towish legacy fallback
    if (id === "towish" && d === (process.env.SHOPIFY_STORE_DOMAIN || "").toLowerCase() && d) return id;
  }
  return null;
}

// ── payload shapes (only the fields we touch) ───────────────────────────────
interface ShopAddress { phone?: string | null }
interface ShopCustomer { first_name?: string; last_name?: string; phone?: string | null; email?: string | null }
interface ShopLineItem { title: string; quantity: number }
interface ShopFulfillment {
  id: number;
  shipment_status?: string | null;
  tracking_number?: string | null;
  tracking_numbers?: string[];
  tracking_url?: string | null;
  tracking_urls?: string[];
  tracking_company?: string | null;
}
export interface ShopOrderPayload {
  id: number;
  name: string;
  email?: string | null;
  phone?: string | null;
  total_price?: string;
  currency?: string;
  financial_status?: string;
  gateway?: string;
  payment_gateway_names?: string[];
  checkout_token?: string;
  checkout_id?: number;
  customer?: ShopCustomer;
  billing_address?: ShopAddress;
  shipping_address?: ShopAddress;
  line_items?: ShopLineItem[];
  fulfillments?: ShopFulfillment[];
}
export interface ShopCheckoutPayload {
  id: number;
  token?: string;
  email?: string | null;
  phone?: string | null;
  abandoned_checkout_url?: string;
  total_price?: string;
  customer?: ShopCustomer;
  billing_address?: ShopAddress;
  shipping_address?: ShopAddress;
  line_items?: ShopLineItem[];
}

// ── extraction helpers ──────────────────────────────────────────────────────
export function pickPhone(p: { phone?: string | null; customer?: ShopCustomer; billing_address?: ShopAddress; shipping_address?: ShopAddress }): string | null {
  return p.phone || p.customer?.phone || p.shipping_address?.phone || p.billing_address?.phone || null;
}
export function customerName(c?: ShopCustomer): string {
  const n = `${c?.first_name ?? ""} ${c?.last_name ?? ""}`.trim();
  return n || "there";
}
function money(amount?: string, currency = "INR"): string {
  const n = parseFloat(amount ?? "0");
  const sym = currency === "INR" ? "₹" : "";
  return `${sym}${n.toLocaleString("en-IN")}`;
}
export function isCOD(p: ShopOrderPayload): boolean {
  const gateways = [p.gateway ?? "", ...(p.payment_gateway_names ?? [])].join(" ").toLowerCase();
  if (/cash on delivery|\bcod\b/.test(gateways)) return true;
  // Fallback: unpaid at creation with no online gateway ≈ COD.
  return p.financial_status === "pending" && !gateways.includes("razorpay") && !gateways.includes("card");
}
function firstTracking(f?: ShopFulfillment): { number: string; url: string; company: string } {
  return {
    number: f?.tracking_number || f?.tracking_numbers?.[0] || "",
    url: f?.tracking_url || f?.tracking_urls?.[0] || "",
    company: f?.tracking_company || "your courier",
  };
}
function lineSummary(items?: ShopLineItem[]): string {
  if (!items?.length) return "your items";
  const first = items[0].title;
  return items.length > 1 ? `${first} + ${items.length - 1} more` : first;
}

// ── trigger → template body vars ────────────────────────────────────────────
// Returns the ordered bodyVars + optional dynamic button-url suffix for a
// given trigger, aligned with the default template definitions.
export interface BuiltVars { bodyVars: string[]; buttonUrl?: string }

export function buildOrderVars(trigger: Trigger, p: ShopOrderPayload, fulfillment?: ShopFulfillment): BuiltVars {
  const name = customerName(p.customer);
  const total = money(p.total_price, p.currency);
  const t = firstTracking(fulfillment);
  switch (trigger) {
    case "order_confirmed":
    case "cod_confirmation":
    case "order_paid":
      return { bodyVars: [name, p.name, total] };
    case "order_cancelled":
    case "out_for_delivery":
    case "order_delivered":
    case "order_rto":
      return { bodyVars: [name, p.name], buttonUrl: t.url || undefined };
    case "order_shipped":
      return { bodyVars: [name, p.name, t.company, t.number], buttonUrl: t.url || undefined };
    default:
      return { bodyVars: [name, p.name] };
  }
}

export function buildCartVars(p: ShopCheckoutPayload, discountCode: string): BuiltVars {
  return {
    bodyVars: [customerName(p.customer), lineSummary(p.line_items), discountCode],
    buttonUrl: p.abandoned_checkout_url || undefined,
  };
}

// Map a fulfillment shipment_status to the delivery-stage trigger it fires.
export function shipmentTrigger(status?: string | null): Trigger | null {
  switch ((status ?? "").toLowerCase()) {
    case "out_for_delivery":
      return "out_for_delivery";
    case "delivered":
      return "order_delivered";
    case "failure":
    case "attempted_delivery":
      return "order_rto";
    default:
      return null; // in_transit / confirmed / unknown → no message
  }
}
