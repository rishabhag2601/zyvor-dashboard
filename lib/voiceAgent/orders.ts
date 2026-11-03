import { getDb } from "@/lib/db";
import { orderNameCandidates, orderNumberOf } from "@/lib/orderName";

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

// Accepts "3071", "#3071", " 3071 ", "ZYV-4598". Shopify names Zyvor orders
// "#<digits>" up to #4592 and "ZYV-<digits>" after (see lib/orderName.ts), so
// a "ZYV-" name is kept as it is and anything else becomes "#<digits>". Any
// input containing no digits is left as-is (caller's findFirst will just
// miss, handled as not_found — cheaper than a second error path for a shape
// that shouldn't occur from a real order number).
export function normalizeOrderName(raw: string): string {
  const trimmed = String(raw).trim();
  const digits = orderNumberOf(trimmed);
  if (!digits) return trimmed;
  return /^ZYV/i.test(trimmed) && /^\d+$/.test(digits) ? `ZYV-${digits}` : `#${digits}`;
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
  // Both spellings: the voice agent may pass "4598" for order "ZYV-4598".
  const order = await db.order.findFirst({ where: { brand: VOICE_AGENT_BRAND, name: { in: orderNameCandidates(orderIdRaw) } } });
  if (!order) return { status: "not_found" };

  if (phone) {
    const want = normPhone(phone);
    const have = normPhone(order.phone);
    if (!want || !have || want !== have) return { status: "phone_mismatch" };
  }

  const shipment = await db.shipment.findFirst({
    where: { brand: VOICE_AGENT_BRAND, provider: "shipmozo", shopifyOrderName: order.name },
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
// "ear cuff" added 2026-09-26: ear-cuff orders opened with "ek product ka
// order" and the customer asked what the product was (#3480).
const ITEM_CATEGORY_KEYWORDS = ["bracelet", "ring", "necklace", "pendant", "chain", "ear cuff"];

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

// Spoken product name for the voice agent: "Zyvor" + main material + style
// word + type + audience, e.g. "Black Onyx Signet Ring for Men – Stainless
// Steel Statement Ring" → "Zyvor stainless steel signet ring for men". The
// full Shopify title is long, and the agent read it in broken pieces on
// #3481 (owner asked for short names, 2026-09-26). Material is searched in
// the whole title, including the part after "–"/"|", because that is where
// some titles keep it. First match in this list wins.
const SPOKEN_MATERIALS: [RegExp, string][] = [
  [/\b925 silver\b/, "silver"],
  [/\btungsten\b/, "tungsten"],
  [/\bstainless steel\b/, "stainless steel"],
  [/\bsteel\b/, "steel"],
  [/\bleatherite\b/, "leatherite"],
  [/\blava\b/, "lava bead"],
  [/\bhematite\b/, "hematite"],
  [/\btiger eye\b/, "tiger eye"],
  [/\blapis\b/, "lapis"],
  [/\bpyrite\b/, "pyrite"],
  [/\bturquoise\b/, "turquoise"],
  [/\bmoss agate\b/, "moss agate"],
  [/\bevil eye\b/, "evil eye"],
  [/\bwood(en)?\b/, "wooden"],
  [/\bsilver\b/, "silver"],
  [/\bbead(ed)?\b/, "beaded"],
];
const SPOKEN_STYLES = ["signet", "cuff", "pendant", "rope chain", "cuban chain", "snake chain"];

export function shortItemName(title: string | null | undefined): string {
  if (!title) return "Zyvor product";
  const clean = title.replace(/[^\x20-\x7E–|]/g, " ").replace(/\s+/g, " ").trim();
  const lower = clean.toLowerCase();

  const type = deriveItemCategory(clean);
  if (type === "product") {
    // Unknown type: use the title up to the first separator, as it is.
    const head = clean.split(/\s[–|-]\s/)[0].replace(/^zyvor\s+/i, "");
    return `Zyvor ${head}`;
  }
  const style = type === "ear cuff" ? undefined : SPOKEN_STYLES.find((s) => new RegExp(`\\b${s} ${type}\\b`).test(lower));
  const material = SPOKEN_MATERIALS.find(([re]) => re.test(lower))?.[1];
  const audience = /\bfor women\b/.test(lower) ? "for women" : /\b(for men|men'?s|mens)\b/.test(lower) ? "for men" : undefined;
  return ["Zyvor", material, style, type, audience].filter(Boolean).join(" ");
}

// Customer name as the agent should say it. Shopify names arrive as typed,
// e.g. "FirozShaikh ." (#3480: the agent said "FirozShaikh . ji"). Drops
// stray punctuation and digits, splits joined names at a lower-to-upper case
// change ("FirozShaikh" -> "Firoz Shaikh"), collapses spaces, and drops
// single letters and repeated words.
export function speakableCustomerName(raw: string | null | undefined): string {
  const name = (raw ?? "")
    .replace(/[^\p{L}\p{M}\s'-]/gu, " ")
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replace(/(^|\s)['-]+|['-]+(?=\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Single letters and repeats read badly ("Mathew j ji", "Jk Jk ji",
  // 2026-09-26): drop them, unless nothing else is left.
  const seen = new Set<string>();
  const parts = name.split(" ").filter((p) => {
    const key = p.toLowerCase();
    if (p.length < 2 || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return parts.join(" ") || name || "Customer";
}
