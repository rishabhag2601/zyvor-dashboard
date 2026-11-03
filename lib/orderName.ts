// Shopify order names. Zyvor orders up to #4592 are "#<digits>"; from
// 2026-11-03 Shopify names them "ZYV-<digits>" (customers see "Ref. ID:
// ZYV-4598"). Towish and Shukham still use "#". Old and new numbers never
// overlap, so a bare number maps to exactly one real order: look it up under
// both spellings with orderNameCandidates().

// Matches an order number written in free text: "#4192", "# 4192",
// "ZYV-4598", "ZYV 4598", "zyv4598". Group 1 is the digits.
export const ORDER_REF_RE = /(?:#|\bZYV[\s-]?)\s?(\d{3,6})\b/gi;

// "#4598" / "ZYV-4598" / "4598" -> "4598". Anything else is returned trimmed.
export function orderNumberOf(name: string): string {
  return String(name).trim().replace(/^(?:#|ZYV[\s-]?)\s*/i, "");
}

// Every name a Shopify order with this number can have, for `name: { in }`.
export function orderNameCandidates(raw: string): string[] {
  const num = orderNumberOf(raw);
  if (!/^\d+$/.test(num)) return [String(raw).trim()];
  return [`#${num}`, `ZYV-${num}`];
}
