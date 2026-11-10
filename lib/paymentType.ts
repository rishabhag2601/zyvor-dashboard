// Partial-paid COD: the customer paid part of the order online and Shopify
// tags it PPCOD. Shipmozo still ships it as COD (the courier collects the
// rest), so Shipment.paymentType stays "COD"; every screen shows it as
// "Partial Paid" instead. Owner request 2026-11-10.
export const PPCOD_TAG = "PPCOD";
export const PARTIAL_PAID_LABEL = "Partial Paid";

// Tags arrive either as an array (webparex rows) or as the JSON text stored
// in Shipment.orderTags / Order.tags.
function tagList(tags: string[] | string | null | undefined): string[] {
  if (Array.isArray(tags)) return tags;
  if (!tags) return [];
  try {
    const parsed = JSON.parse(tags);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export function isPartialPaid(paymentType: string | null | undefined, tags: string[] | string | null | undefined): boolean {
  return paymentType?.toUpperCase() === "COD" && tagList(tags).includes(PPCOD_TAG);
}

// Display label for a payment type: "Partial Paid" for COD + PPCOD, else the
// payment type unchanged.
export function paymentTypeLabel(paymentType: string | null, tags: string[] | string | null | undefined): string | null {
  return isPartialPaid(paymentType, tags) ? PARTIAL_PAID_LABEL : paymentType;
}
