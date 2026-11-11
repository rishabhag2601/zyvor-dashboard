// A customer's tap on the cod_confirmation template's quick-reply buttons
// ("Confirm order" / "Cancel order"), arriving through the Meta webhook.
// Owner decision 2026-11-11:
//   Confirm → 1st Call = ORDER_CONFIRMED (calledBy "whatsapp"), which every
//             confirmation check already reads, so AI calling skips the order.
//             A risky customer (another order of theirs is RTO / undelivered /
//             in transit, same rule as an AI-call confirm) only gets a note
//             for staff, never the 1st Call.
//   Cancel  → a note for staff only. Never a real cancel: one mis-tap must not
//             cancel a real order.
// Zyvor only: OrderCall / OrderComment / AI calling are Zyvor features
// (every Towish order already counts as confirmed).
import { getDb } from "../db";
import type { StoreId } from "../stores";
import { assessCustomerRtoRisk, flagOrderComment } from "../voiceAgent/aiCalling";

export type CodReplyIntent = "confirm" | "cancel";

export function codReplyIntent(text: string): CodReplyIntent | null {
  const t = text.toLowerCase();
  if (/\bcancel\b/.test(t)) return "cancel";
  if (/\bconfirm\b/.test(t)) return "confirm";
  return null;
}

function stamp(): string {
  return new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

export async function applyCodReply(brand: StoreId, orderName: string, phone: string, intent: CodReplyIntent): Promise<string> {
  if (brand !== "zyvor") return "not zyvor: logged only";
  const db = getDb(brand);

  if (intent === "cancel") {
    await flagOrderComment(orderName, `[WhatsApp ${stamp()}] Customer tapped "Cancel order" on the COD confirmation message. Not cancelled automatically: confirm with the customer and cancel by hand.`);
    return "cancel flagged for staff";
  }

  const existing = await db.orderCall.findUnique({ where: { brand_orderName_callNumber: { brand, orderName, callNumber: 1 } } });
  if (existing) {
    await flagOrderComment(orderName, `[WhatsApp ${stamp()}] Customer tapped "Confirm order". 1st Call was already ${existing.outcome}, left unchanged.`);
    return `confirm noted, 1st Call already ${existing.outcome}`;
  }

  const risk = await assessCustomerRtoRisk(orderName, phone);
  if (risk.risky) {
    await flagOrderComment(orderName, `[WhatsApp ${stamp()}] Customer tapped "Confirm order", but not auto-confirmed: risky customer (${risk.reason}). Confirm by call.`);
    return "confirm held: risky customer";
  }

  await db.orderCall.create({ data: { brand, orderName, callNumber: 1, outcome: "ORDER_CONFIRMED", calledBy: "whatsapp" } });
  await flagOrderComment(orderName, `[WhatsApp ${stamp()}] Customer confirmed the order with the WhatsApp button.`);
  return "confirmed (1st Call)";
}
