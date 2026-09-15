import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { checkSarvamSecret, unauthorized, checkRateLimit, rateLimited } from "@/lib/voiceAgent/security";
import { VOICE_AGENT_BRAND } from "@/lib/voiceAgent/orders";
import { resolveProductUrl } from "@/lib/voiceAgent/products";
import { normalizePhone } from "@/lib/whatsapp/phone";
import { logVoiceAgentEvent } from "@/lib/voiceAgent/log";

// Upsell only — does NOT place an order, just gets the customer a link to buy
// it themselves. See docs/voice-agent-api.md.
//
// Manual-for-now by design (2026-09-14 correction): Zyvor has no
// Meta-APPROVED WhatsApp template yet (business-initiated WhatsApp messages
// can't carry arbitrary free text/links without one — see CLAUDE.md
// Gotchas), so this endpoint makes NO attempt to send anything itself. It
// only queues the request into VoiceAgentPendingShare for a staff member to
// action by hand from the WhatsApp tab's "Voice Agent" sub-tab
// (app/[store]/whatsapp/page.tsx) — send the link themselves, then mark it
// done. The voice agent should tell the customer "we'll share the link on
// WhatsApp" and nothing more specific than that.
export async function POST(req: NextRequest) {
  if (!checkSarvamSecret(req)) return unauthorized();
  if (!checkRateLimit("send-product-link", 60)) return rateLimited();

  const body = await req.json().catch(() => ({}));
  const phoneRaw = typeof body.phone === "string" ? body.phone.trim() : "";
  const productUrlInput = typeof body.product_url === "string" ? body.product_url.trim() : "";
  const productId = typeof body.product_id === "string" ? body.product_id.trim() : "";
  const productName = typeof body.product_name === "string" ? body.product_name.trim() : null;
  const orderId = typeof body.order_id === "string" ? body.order_id.trim() : null;

  if (!phoneRaw) return NextResponse.json({ ok: false, error: "phone is required" }, { status: 400 });
  if (!productUrlInput && !productId) {
    return NextResponse.json({ ok: false, error: "product_url or product_id is required" }, { status: 400 });
  }

  const phone = normalizePhone(phoneRaw);
  if (!phone) return NextResponse.json({ ok: false, error: "invalid phone number" }, { status: 400 });

  const productUrl = productUrlInput || (productId ? await resolveProductUrl(productId) : null);
  if (!productUrl) {
    return NextResponse.json({ ok: false, error: "Could not resolve a product URL for that product_id" }, { status: 400 });
  }

  const db = getDb(VOICE_AGENT_BRAND);
  const share = await db.voiceAgentPendingShare.create({
    data: { brand: VOICE_AGENT_BRAND, phone, productUrl, productName, orderId, status: "pending" },
  });

  void logVoiceAgentEvent({
    endpoint: "send-product-link", orderId, phone, requestJson: body, resultOk: true,
  });

  return NextResponse.json({
    ok: true,
    queued: true,
    pending_share_id: share.id,
    message: "We'll share the link on WhatsApp.",
  });
}
