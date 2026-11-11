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
  created_at?: string;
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
// Pure COD only. A partly-paid COD order (Fastrr PPCOD: advance paid online,
// rest on delivery, financial_status "partially_paid") already counts as
// confirmed everywhere in the dashboard, so it gets the plain order message.
export function isCOD(p: ShopOrderPayload): boolean {
  if (p.financial_status === "partially_paid") return false;
  const gateways = [p.gateway ?? "", ...(p.payment_gateway_names ?? [])].join(" ").toLowerCase();
  if (/cash on delivery|\bcod\b/.test(gateways)) return true;
  // Fallback: unpaid at creation with no online gateway ≈ COD.
  return p.financial_status === "pending" && !gateways.includes("razorpay") && !gateways.includes("card");
}
function firstTracking(f?: ShopFulfillment): { number: string; company: string } {
  return {
    number: f?.tracking_number || f?.tracking_numbers?.[0] || "",
    company: f?.tracking_company || "our courier partner",
  };
}
function lineSummary(items?: ShopLineItem[]): string {
  if (!items?.length) return "your items";
  const first = items[0].title;
  return items.length > 1 ? `${first} + ${items.length - 1} more` : first;
}

// ── trigger → template body vars ────────────────────────────────────────────
// Returns the ordered bodyVars + optional dynamic button-url suffix for a
// given trigger, aligned with the default template definitions. Order
// templates have static URL buttons (account page / brand tracking page), so
// they never get a buttonUrl: Meta refuses a button parameter for a static
// button.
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
    case "order_shipped":
      return { bodyVars: [name, p.name, t.company, t.number || "shared soon"] };
    default:
      return { bodyVars: [name, p.name] };
  }
}

export function buildCartVars(p: ShopCheckoutPayload, discountCode: string, storeDomain: string): BuiltVars {
  return {
    bodyVars: [customerName(p.customer), lineSummary(p.line_items), discountCode],
    buttonUrl: checkoutUrlSuffix(p.abandoned_checkout_url, storeDomain),
  };
}

// The abandoned_cart button is "https://<store domain>/{{1}}", so the send
// needs the part after the domain. A link on any other host (or none) falls
// back to the cart page rather than a broken button.
export function checkoutUrlSuffix(url: string | null | undefined, storeDomain: string): string {
  if (!url) return "cart";
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    if (host !== storeDomain.replace(/^www\./, "")) return "cart";
    const suffix = (u.pathname + u.search).replace(/^\//, "");
    return suffix || "cart";
  } catch {
    return "cart";
  }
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
