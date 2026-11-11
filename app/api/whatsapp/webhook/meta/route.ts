import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { getDb } from "@/lib/db";
import { STORE_IDS, type StoreId } from "@/lib/stores";
import { getBrandSettings } from "@/lib/settingsServer";
import { getWaConfig } from "@/lib/whatsapp/config";
import { normalizePhone } from "@/lib/whatsapp/phone";
import { applyCodReply, codReplyIntent } from "@/lib/whatsapp/codReply";

export const runtime = "nodejs";

// ── GET: subscription verification handshake ────────────────────────────────
// Meta calls this with hub.verify_token; we accept if it matches the global env
// token or any store's configured wa_verify_token.
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const mode = p.get("hub.mode");
  const token = p.get("hub.verify_token");
  const challenge = p.get("hub.challenge");
  if (mode !== "subscribe" || !token) return NextResponse.json({ error: "bad request" }, { status: 400 });

  if (token === process.env.WA_VERIFY_TOKEN) return new NextResponse(challenge ?? "", { status: 200 });
  for (const brand of STORE_IDS) {
    const s = await getBrandSettings(brand);
    if (s.wa_verify_token && s.wa_verify_token === token) {
      return new NextResponse(challenge ?? "", { status: 200 });
    }
  }
  return NextResponse.json({ error: "verify token mismatch" }, { status: 403 });
}

// Match the WABA phone_number_id in the payload to one of our stores.
async function brandFromPhoneId(phoneId: string): Promise<StoreId | null> {
  for (const brand of STORE_IDS) {
    const cfg = await getWaConfig(brand);
    if (cfg.phoneId && cfg.phoneId === phoneId) return brand;
  }
  return null;
}

// Fails closed: without the app secret nothing proves a POST came from Meta,
// and an unsigned one could fake opt-outs or COD confirmations.
function verifySignature(raw: string, header: string | null, appSecret: string): boolean {
  if (!appSecret || !header) return false;
  const expected = "sha256=" + crypto.createHmac("sha256", appSecret).update(raw, "utf8").digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(header));
  } catch {
    return false;
  }
}

const WA_STATUS: Record<string, string> = { sent: "sent", delivered: "delivered", read: "read", failed: "failed" };

// ── POST: delivery/read receipts + inbound messages ─────────────────────────
export async function POST(req: NextRequest) {
  const raw = await req.text();
  let body: WaWebhookBody;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "bad json" }, { status: 400 });
  }

  const value = body.entry?.[0]?.changes?.[0]?.value;
  const phoneId = value?.metadata?.phone_number_id;
  if (!phoneId) return NextResponse.json({ ok: true }); // non-message event

  const brand = await brandFromPhoneId(phoneId);
  if (!brand) return NextResponse.json({ ok: true }); // not ours

  const cfg = await getWaConfig(brand);
  if (!verifySignature(raw, req.headers.get("x-hub-signature-256"), cfg.appSecret)) {
    console.error(`[wa meta webhook] ${brand}: rejected, ${cfg.appSecret ? "bad signature" : "app secret not set ({BRAND}_WA_APP_SECRET or WhatsApp → Settings)"}`);
    return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  }

  try {
    await handleStatuses(brand, value.statuses ?? []);
    await handleInbound(brand, value.messages ?? []);
  } catch (e) {
    console.error("[wa meta webhook]", e);
  }
  return NextResponse.json({ ok: true });
}

// Delivery/read receipts → advance the WaMessage status (never downgrade).
const RANK: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3, failed: 1 };
async function handleStatuses(brand: StoreId, statuses: WaStatus[]): Promise<void> {
  const db = getDb(brand);
  for (const s of statuses) {
    const next = WA_STATUS[s.status];
    if (!next) continue;
    const msg = await db.waMessage.findFirst({ where: { waMessageId: s.id } });
    if (!msg) continue;
    if (next !== "failed" && (RANK[next] ?? 0) <= (RANK[msg.status] ?? 0)) continue;
    await db.waMessage.update({
      where: { id: msg.id },
      data: { status: next, ...(next === "failed" ? { error: s.errors?.[0]?.title ?? "failed" } : {}) },
    });
  }
}

// Inbound: log it, honour STOP opt-out, note COD button confirm/cancel.
async function handleInbound(brand: StoreId, messages: WaMessage[]): Promise<void> {
  const db = getDb(brand);
  for (const m of messages) {
    const phone = normalizePhone(m.from) ?? m.from;
    const text = (m.text?.body || m.button?.text || m.interactive?.button_reply?.title || "").trim();
    const lower = text.toLowerCase();

    // Link the reply back to the message it answered (for COD → order context).
    let orderName = "";
    let answeredTemplate = "";
    if (m.context?.id) {
      const orig = await db.waMessage.findFirst({ where: { waMessageId: m.context.id } });
      orderName = orig?.orderName ?? "";
      answeredTemplate = orig?.templateKey ?? "";
    }

    // A quick-reply tap on the COD confirmation message (see codReply.ts).
    let codResult = "";
    const intent = m.type === "button" && answeredTemplate === "cod_confirmation" ? codReplyIntent(m.button?.payload || text) : null;
    if (intent && orderName) {
      try {
        codResult = await applyCodReply(brand, orderName, phone, intent);
      } catch (e) {
        codResult = `cod reply failed: ${e instanceof Error ? e.message : String(e)}`;
        console.error("[wa meta webhook] cod reply", orderName, e);
      }
    }

    await db.waMessage.create({
      data: {
        brand, contactPhone: phone, direction: "in", body: codResult ? `${text} → ${codResult}` : text, orderName, status: "delivered",
        trigger: intent ? `cod_${intent}` : "inbound", error: codResult.startsWith("cod reply failed") ? codResult : "",
      },
    });

    if (/^(stop|unsubscribe|opt ?out)\b/.test(lower)) {
      await db.waContact.upsert({
        where: { brand_phone: { brand, phone } },
        update: { optedIn: false, optOutAt: new Date() },
        create: { brand, phone, optedIn: false, optOutAt: new Date() },
      });
    } else if (/^(start|subscribe|opt ?in)\b/.test(lower)) {
      await db.waContact.upsert({
        where: { brand_phone: { brand, phone } },
        update: { optedIn: true, optOutAt: null },
        create: { brand, phone, optedIn: true },
      });
    }
  }
}

// ── payload types (partial) ─────────────────────────────────────────────────
interface WaError { title?: string }
interface WaStatus { id: string; status: string; recipient_id?: string; errors?: WaError[] }
interface WaMessage {
  from: string;
  type?: string;
  text?: { body?: string };
  button?: { text?: string; payload?: string };
  interactive?: { button_reply?: { title?: string } };
  context?: { id?: string };
}
interface WaValue {
  metadata?: { phone_number_id?: string };
  statuses?: WaStatus[];
  messages?: WaMessage[];
}
interface WaWebhookBody {
  entry?: { changes?: { value?: WaValue }[] }[];
}
