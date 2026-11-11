// Shiprocket Fastrr abandoned-cart webhook → the fields cart recovery needs.
//
// Zyvor's checkout is Fastrr, not Shopify's, so Shopify sees almost none of
// the abandoned carts (2 in the week of 2026-11-04). Fastrr pushes them to
// /api/whatsapp/webhook/fastrr instead. Shiprocket publishes no payload
// schema, so this reads the fields by their usual names anywhere in the body.
// Every body is stored in WaWebhookLog; a payload this cannot read is logged
// as "unparsed" and nothing is sent.

export interface FastrrCart {
  cartId: string;
  phone: string;
  name: string;
  email?: string;
  checkoutUrl?: string;
  itemTitles: string[];
}

type Json = unknown;

const PHONE_KEYS = /^(phone|phone_?number|mobile|mobile_?number|customer_?phone|contact_?number|billing_?phone|shipping_?phone)$/i;
const CART_ID_KEYS = /^(cart_?id|cart_?token|checkout_?id|checkout_?token|token|abandoned_?cart_?id|id)$/i;
const URL_KEYS = /(url|link)$/i;
const NAME_KEYS = /^(customer_?name|full_?name|name)$/i;
const EMAIL_KEYS = /^(email|customer_?email)$/i;
const ITEM_TITLE_KEYS = ["title", "product_title", "product_name", "name", "variant_title"];

// Depth-first walk: every (key, value) pair with its depth, objects first so
// a top-level id wins over a nested line-item id.
function walk(node: Json, visit: (key: string, value: Json, depth: number) => void, depth = 0): void {
  if (Array.isArray(node)) {
    for (const v of node) walk(v, visit, depth + 1);
    return;
  }
  if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node as Record<string, Json>)) {
      visit(k, v, depth);
      walk(v, visit, depth + 1);
    }
  }
}

function firstMatch(body: Json, keys: RegExp, accept: (v: string) => boolean): string {
  let best: { v: string; depth: number } | null = null;
  walk(body, (k, v, depth) => {
    if (!keys.test(k)) return;
    if (typeof v !== "string" && typeof v !== "number") return;
    const s = String(v).trim();
    if (!accept(s)) return;
    if (!best || depth < best.depth) best = { v: s, depth };
  });
  return (best as { v: string } | null)?.v ?? "";
}

function itemTitles(body: Json): string[] {
  const titles: string[] = [];
  walk(body, (k, v) => {
    if (!ITEM_ARRAY_KEYS.test(k) || !Array.isArray(v)) return;
    for (const it of v) {
      if (!it || typeof it !== "object") continue;
      const rec = it as Record<string, Json>;
      const key = ITEM_TITLE_KEYS.find((t) => typeof rec[t] === "string" && (rec[t] as string).trim());
      if (key) titles.push((rec[key] as string).trim());
    }
  });
  return [...new Set(titles)];
}

function fullName(body: Json): string {
  const first = firstMatch(body, /^first_?name$/i, (s) => s.length > 0);
  const last = firstMatch(body, /^last_?name$/i, (s) => s.length > 0);
  const joined = `${first} ${last}`.trim();
  if (joined) return joined;
  // "name" also means a product name inside the items, so look outside them.
  return firstMatch(withoutItems(body), NAME_KEYS, (s) => s.length > 0 && !/^\d+$/.test(s));
}

const ITEM_ARRAY_KEYS = /^(items|line_?items|cart_?items|products)$/i;

function withoutItems(node: Json): Json {
  if (Array.isArray(node)) return node.map(withoutItems);
  if (node && typeof node === "object") {
    return Object.fromEntries(
      Object.entries(node as Record<string, Json>).filter(([k]) => !ITEM_ARRAY_KEYS.test(k)).map(([k, v]) => [k, withoutItems(v)])
    );
  }
  return node;
}

export function parseFastrrCart(body: Json): { cart: FastrrCart } | { error: string } {
  const phone = firstMatch(body, PHONE_KEYS, (s) => s.replace(/\D/g, "").length >= 10);
  if (!phone) return { error: "no phone in payload" };
  // Same reason: a line item's "id" must never become the cart id. No id at
  // all: one cart per phone per day, so repeat pushes still dedupe.
  const cartId =
    firstMatch(withoutItems(body), CART_ID_KEYS, (s) => s.length >= 4) ||
    `p${phone.replace(/\D/g, "").slice(-10)}-${new Date().toISOString().slice(0, 10)}`;
  const checkoutUrl = firstMatch(body, URL_KEYS, (s) => /^https?:\/\//.test(s) && /cart|checkout|recover/i.test(s)) || undefined;
  const email = firstMatch(body, EMAIL_KEYS, (s) => s.includes("@")) || undefined;
  return { cart: { cartId, phone, name: fullName(body), email, checkoutUrl, itemTitles: itemTitles(body) } };
}
