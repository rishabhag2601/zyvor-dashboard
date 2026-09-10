import { SHIPMENT_DELIVERED_STATUSES, SHIPMENT_RTO_STATUSES } from "@/lib/constants";

// Map a raw courier/Shipmozo status string to our internal status vocabulary
// used by the shipping UI + PnL (see STATUS_MAP in the shipping page).
export function normalizeStatus(raw: string | null | undefined): string {
  if (!raw) return "pending";
  const lower = raw.toLowerCase();
  // RTO check MUST come before the delivered check — "RTO Delivered" contains
  // the substring "delivered" and would otherwise be misclassified as a
  // successful delivery instead of a return.
  if (SHIPMENT_RTO_STATUSES.some((s) => lower.includes(s))) return "rto";
  // Exact match only — "Undelivered" contains the substring "delivered" and
  // would otherwise be misclassified as a successful delivery.
  if (SHIPMENT_DELIVERED_STATUSES.some((s) => lower === s)) return "delivered";
  if (lower.includes("out for delivery") || lower.includes("out_for_delivery")) return "out_for_delivery";
  if (lower.includes("transit")) return "in_transit";
  if (lower.includes("pickup pending") || lower === "scheduled") return "pickup_scheduled";
  if (lower.includes("pickup scheduled") || lower.includes("pickup_scheduled")) return "pickup_scheduled";
  // "picked" alone misses "Pickup Completed" — "pickup" doesn't contain the
  // substring "picked" (pickup vs picked), so that raw text fell through to
  // the generic catchall below and produced a stray "pickup_completed"
  // status distinct from "picked_up" (found live 2026-08-27, 20 rows split
  // off from the Shipments tab's Picked Up bucket). Checked after the
  // pickup-pending/pickup-scheduled branches above, so this can't shadow them.
  if (lower.includes("picked") || lower.includes("pickup") || lower.includes("rider assigned")) return "picked_up";
  if (lower.includes("cancel")) return "cancelled";
  return lower.replace(/\s+/g, "_");
}
