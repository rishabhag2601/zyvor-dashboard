import { getDb } from "@/lib/db";

// Zyvor-only surface (see docs/voice-agent-api.md) — brand is fixed, never
// derived from a cookie (Sarvam calls carry no session/cookie at all).
export const VOICE_AGENT_BRAND = "zyvor" as const;

// Same last-10-digits comparison used by app/api/shipmozo/shipments/route.ts's
// customer-clustering (normPhone) — strips +91/0/country-code noise so a
// phone passed in any common format still matches Order.phone.
export function normPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let digits = String(raw).replace(/\D/g, "");
  if (digits.length > 10) digits = digits.slice(-10);
  return digits.length === 10 ? digits : null;
}

// Accepts "3071", "#3071", " 3071 " — Shopify order names on this store are
// always "#<digits>". Any input containing no digits is left as-is (caller's
// findFirst will just miss, handled as not_found — cheaper than a second
// error path for a shape that shouldn't occur from a real order number).
export function normalizeOrderName(raw: string): string {
  const trimmed = String(raw).trim();
  const digits = trimmed.replace(/^#/, "");
  return digits ? `#${digits}` : trimmed;
}

export type OrderLookupResult =
  | { status: "not_found" }
  | { status: "phone_mismatch" }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  | { status: "ok"; order: any; shipment: any | null };

// Shared order+shipment lookup for order-lookup, cancel-order and
// call-outcome — all three need "find this order, optionally verify it
// belongs to this phone" and must never leak one customer's order to another
// caller who guessed/brute-forced an order number without the right phone.
export async function findOrder(orderIdRaw: string, phone?: string | null): Promise<OrderLookupResult> {
  const db = getDb(VOICE_AGENT_BRAND);
  const name = normalizeOrderName(orderIdRaw);

  const order = await db.order.findFirst({ where: { brand: VOICE_AGENT_BRAND, name } });
  if (!order) return { status: "not_found" };

  if (phone) {
    const want = normPhone(phone);
    const have = normPhone(order.phone);
    if (!want || !have || want !== have) return { status: "phone_mismatch" };
  }

  const shipment = await db.shipment.findFirst({
    where: { brand: VOICE_AGENT_BRAND, provider: "shipmozo", shopifyOrderName: name },
  });

  return { status: "ok", order, shipment };
}

// Order.lineItems is a JSON snapshot (see app/api/shipmozo/shipments/route.ts's
// own parseLineItems for the canonical shape) — title/quantity only needed
// here, price isn't part of any voice-agent response.
export function parseItemNames(raw: string): { title: string; quantity: number }[] {
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.map((li) => ({ title: String(li.title ?? "item"), quantity: Number(li.quantity ?? 1) }));
  } catch {
    return [];
  }
}

// Order.lineItems never carries a product-type field (sync-zyvor.mjs's
// GraphQL query only fetches title/quantity/sku/product{id}/variant — see
// scripts/sync-zyvor.mjs) — so category has to come from the TITLE, not a
// separate type column. Real Zyvor titles follow "<adjectives/material>
// [<style word>] <TYPE> for <audience>" — the true category is whichever
// keyword appears LAST, not first, confirmed against all 61 distinct titles
// in zyvor.db at the time this was written: "Rope Chain Necklace" / "Cuban
// Chain Bracelet" / "Titan Chain ... Ring" all have "chain" as a style
// modifier, not the type — the word AFTER it wins. Same logic makes "X
// Pendant Necklace for Y" correctly resolve to "necklace" (a full necklace
// with a pendant charm) while a standalone "Zyvor Onyx Tile Pendant" (no
// trailing "Necklace") correctly resolves to "pendant" (sold on its own,
// no chain) — a real, meaningful catalog distinction, not just a heuristic
// quirk. "chain" only wins when nothing else follows it (e.g. "Silver Snake
// Chain for Men", "Stainless Steel Silver Eagle Chain" — genuine standalone
// chain products). Falls back to "product" for anything outside these 5
// categories (rings/bracelets/necklaces/pendants/chains are Zyvor's main
// lines — ear cuffs, the one-off "Ottoman Stool" novelty item, etc. all
// correctly fall through).
const ITEM_CATEGORY_KEYWORDS = ["bracelet", "ring", "necklace", "pendant", "chain"];

export function deriveItemCategory(title: string | null | undefined): string {
  if (!title) return "product";
  const lower = title.toLowerCase();
  let best: { word: string; index: number } | null = null;
  for (const word of ITEM_CATEGORY_KEYWORDS) {
    const re = new RegExp(`\\b${word}\\b`, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(lower))) {
      if (!best || m.index > best.index) best = { word, index: m.index };
    }
  }
  return best?.word ?? "product";
}
