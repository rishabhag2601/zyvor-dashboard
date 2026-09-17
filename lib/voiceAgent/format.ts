// Speakable formatting for the Sarvam voice-agent endpoints — every value
// these endpoints return is read aloud by a voice AI to a customer on a
// phone call, so raw DB values (ISO timestamps, bare numbers, internal
// status keys) are never returned as-is. See docs/voice-agent-api.md.

export function speakRupees(n: number | null | undefined): string {
  if (n == null) return "not available";
  return `${Math.round(n)} rupees`;
}

// Shared by order-lookup's amount_due response field and triggerZyvorCall's
// cod_amount call-start variable (extracted 2026-09-16 so the two can't
// drift) — a PREPAID order has nothing to collect, so it's always "already
// paid online" regardless of codAmount; only a COD order ever speaks a real
// figure, and even then codAmount can be null (unsynced) — speakRupees
// already says "not available" for that case.
export function speakAmountDue(paymentType: string | null | undefined, codAmount: number | null | undefined): string {
  if (paymentType === "COD") return speakRupees(codAmount);
  return "0 rupees, already paid online";
}

// "12 September" — day + full month name, no year (matches the style asked
// for; these are always recent/current orders, year would be redundant
// noise for a phone call).
export function speakDate(d: Date | string | null | undefined): string {
  if (!d) return "not available";
  const date = typeof d === "string" ? new Date(d) : d;
  if (Number.isNaN(date.getTime())) return "not available";
  return new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "long", timeZone: "Asia/Kolkata" }).format(date);
}

// Shipment.status raw keys -> a phrase natural to say to a customer, distinct
// from STATUS_MAP's short dashboard badge labels in app/[store]/shipping/page.tsx
// (e.g. "rto" there is the badge "RTO"; here it's a full spoken sentence).
const STATUS_SPEAK: Record<string, string> = {
  new_order: "placed and being processed",
  pickup_scheduled: "pickup scheduled with the courier",
  picked_up: "picked up by the courier",
  in_transit: "in transit",
  out_for_delivery: "out for delivery",
  delivered: "delivered",
  return_initiated: "being returned",
  rto: "returned to us",
  cancelled: "cancelled",
  pending: "pending",
};

export function speakStatus(status: string | null | undefined): string {
  if (!status) return "not available";
  return STATUS_SPEAK[status] ?? status.replace(/_/g, " ");
}
