import { NextRequest, NextResponse } from "next/server";
import { checkSarvamSecret, unauthorized, checkRateLimit, rateLimited } from "@/lib/voiceAgent/security";
import { findOrder, parseItemNames } from "@/lib/voiceAgent/orders";
import { speakRupees, speakDate, speakStatus } from "@/lib/voiceAgent/format";
import { logVoiceAgentEvent } from "@/lib/voiceAgent/log";

// Tier 1, read-only. See docs/voice-agent-api.md for the full contract.
export async function POST(req: NextRequest) {
  if (!checkSarvamSecret(req)) return unauthorized();
  if (!checkRateLimit("order-lookup", 120)) return rateLimited();

  const body = await req.json().catch(() => ({}));
  const orderId = typeof body.order_id === "string" ? body.order_id.trim() : "";
  const phone = typeof body.phone === "string" ? body.phone.trim() : undefined;

  if (!orderId) {
    return NextResponse.json({ ok: false, error: "order_id is required" }, { status: 400 });
  }

  const result = await findOrder(orderId, phone);

  if (result.status !== "ok") {
    // Same generic message for both cases — don't let a caller distinguish
    // "wrong order number" from "right number, wrong phone" (order-number
    // enumeration protection). Real reason still goes to the audit log.
    const notFoundBody = {
      ok: false,
      reason: "not_found",
      message: "I couldn't find an order matching those details. Could you double-check the order number?",
    };
    void logVoiceAgentEvent({
      endpoint: "order-lookup", orderId, phone, requestJson: body, responseJson: notFoundBody,
      resultOk: false, errorNote: result.status,
    });
    return NextResponse.json(notFoundBody);
  }

  const { order, shipment } = result;
  const items = parseItemNames(order.lineItems);
  const paymentType: string | null = shipment?.paymentType ?? null;
  const isCod = paymentType === "COD";

  const responseBody = {
    ok: true,
    order_id: order.name,
    items: items.map((i) => ({ name: i.title, quantity: i.quantity })),
    items_summary: items.map((i) => (i.quantity > 1 ? `${i.title} times ${i.quantity}` : i.title)).join(", ") || "not available",
    payment_type: isCod ? "Cash on Delivery" : paymentType === "PREPAID" ? "Prepaid, already paid online" : "not available",
    amount_due: isCod ? speakRupees(shipment?.codAmount ?? null) : "0 rupees, already paid online",
    order_date: speakDate(order.createdAt),
    status: shipment ? speakStatus(shipment.status) : "order received, not yet handed to courier",
    estimated_delivery: shipment?.expectedDelivery ? speakDate(shipment.expectedDelivery) : "not available yet",
    tracking_available: !!shipment?.awbNumber,
  };

  // responseJson logged verbatim (2026-09-16) — added after a "agent spoke
  // wrong amount" report (#3181, 999 vs spoken 699) turned out unprovable
  // from the audit trail: requestJson alone confirms Sarvam called us for
  // the right order, but not what we actually told it back. This closes
  // that gap for the next occurrence.
  void logVoiceAgentEvent({
    endpoint: "order-lookup", orderId: order.name, phone, requestJson: body, responseJson: responseBody, resultOk: true,
  });

  return NextResponse.json(responseBody);
}
