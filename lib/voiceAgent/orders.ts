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
