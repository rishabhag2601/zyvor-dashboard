import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { checkSarvamSecret, unauthorized, checkRateLimit, rateLimited } from "@/lib/voiceAgent/security";
import { VOICE_AGENT_BRAND } from "@/lib/voiceAgent/orders";
import { resolveProductUrl } from "@/lib/voiceAgent/products";
import { normalizePhone } from "@/lib/whatsapp/phone";
import { sendTemplate } from "@/lib/whatsapp/send";
import { logVoiceAgentEvent } from "@/lib/voiceAgent/log";

// Upsell only — does NOT place an order, just gets the customer a link to buy
// it themselves. See docs/voice-agent-api.md.
//
// Real delivery needs a Meta-APPROVED WhatsApp template (business-initiated
// messages outside a template can't carry arbitrary free text/links). As of
// this endpoint's build, Zyvor has WA API credentials configured but every
// WaTemplate row is status=DRAFT — none APPROVED, and none created for this
// purpose specifically ("voice_agent_product_link"). So today this always
// falls into the stub branch below; the moment someone creates + gets that
// template approved on Meta, sends here start going out for real with zero
// code change.
const TEMPLATE_KEY = "voice_agent_product_link";

export async function POST(req: NextRequest) {
  if (!checkSarvamSecret(req)) return unauthorized();
  if (!checkRateLimit("send-product-link", 60)) return rateLimited();

  const body = await req.json().catch(() => ({}));
  const phoneRaw = typeof body.phone === "string" ? body.phone.trim() : "";
  const productUrlInput = typeof body.product_url === "string" ? body.product_url.trim() : "";
  const productId = typeof body.product_id === "string" ? body.product_id.trim() : "";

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
  const tpl = await db.waTemplate.findUnique({ where: { brand_key: { brand: VOICE_AGENT_BRAND, key: TEMPLATE_KEY } } });

  let result: { channel: string; sent: boolean; stub: boolean; note: string; waMessageId?: string };

  if (tpl && tpl.status === "APPROVED") {
    const sendResult = await sendTemplate({
      brand: VOICE_AGENT_BRAND, templateKey: TEMPLATE_KEY, to: phone,
      bodyVars: [productUrl], trigger: "voice_agent_product_link",
    });
    result = {
      channel: "whatsapp", sent: sendResult.ok, stub: false,
      note: sendResult.ok ? "Sent via WhatsApp" : `WhatsApp send failed: ${sendResult.error}`,
      waMessageId: sendResult.ok ? sendResult.waMessageId : undefined,
    };
  } else {
    // No sending channel configured yet — log the intent (visible in the
    // existing WhatsApp message log) and report success with a clear flag,
    // per this endpoint's explicit stub-if-unwired contract.
    await db.waMessage.create({
      data: {
        brand: VOICE_AGENT_BRAND, contactPhone: phone, direction: "out",
        templateKey: TEMPLATE_KEY, trigger: "voice_agent_product_link",
        status: "queued", body: `[STUB — no approved send channel] Product link for ${phone}: ${productUrl}`,
      },
    });
    result = {
      channel: "none", sent: false, stub: true,
      note: tpl
        ? `WhatsApp template "${TEMPLATE_KEY}" exists but is not approved yet (status: ${tpl.status}). Get it approved on Meta to enable real sends.`
        : `No WhatsApp template named "${TEMPLATE_KEY}" is configured for Zyvor yet, and no SMS provider is wired up in this codebase. Create + approve that template (Settings > WhatsApp) to enable real sends.`,
    };
  }

  void logVoiceAgentEvent({
    endpoint: "send-product-link", phone, requestJson: body, resultOk: true,
    errorNote: result.stub ? "stub_no_channel" : null,
  });

  return NextResponse.json({
    ok: true,
    channel_configured: !result.stub,
    channel: result.channel,
    message: result.stub
      ? "I've noted that down — I'll make sure you get the link."
      : "Sent! Check your WhatsApp for the link.",
    detail: result.note,
  });
}
