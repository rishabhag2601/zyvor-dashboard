import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { getDb } from "@/lib/db";
import { isStoreId, type StoreId, requireStoreInfo } from "@/lib/stores";
import { getFastrrWebhookSecret } from "@/lib/whatsapp/config";
import { parseFastrrCart } from "@/lib/whatsapp/fastrr";
import { enqueueCartRecovery } from "@/lib/whatsapp/process";
import { checkoutUrlSuffix } from "@/lib/whatsapp/shopify";

export const runtime = "nodejs";

// Shiprocket Fastrr "Abandoned Cart" webhook → WhatsApp cart recovery.
// Set up in the Fastrr dashboard as a webhook of type Abandoned Cart, URL
// https://<dashboard host>/api/whatsapp/webhook/fastrr?brand=zyvor, header
// Authorization: Bearer <secret from WhatsApp → Settings>. Public route
// (middleware excludes api/whatsapp/webhook); the secret is the only barrier.
function authorized(header: string, secret: string): boolean {
  if (!secret || !header) return false;
  const given = header.replace(/^Bearer\s+/i, "").trim();
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function itemSummary(titles: string[]): string {
  if (!titles.length) return "your items";
  return titles.length > 1 ? `${titles[0]} + ${titles.length - 1} more` : titles[0];
}

export async function POST(req: NextRequest) {
  const brandParam = req.nextUrl.searchParams.get("brand") ?? "";
  if (!isStoreId(brandParam)) return NextResponse.json({ error: "unknown brand" }, { status: 400 });
  const brand: StoreId = brandParam;

  const secret = await getFastrrWebhookSecret(brand);
  if (!authorized(req.headers.get("authorization") ?? "", secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const raw = await req.text();
  const db = getDb(brand);
  const log = await db.waWebhookLog.create({ data: { brand, source: "fastrr", payload: raw.slice(0, 50_000) } });
  const done = async (result: string, status = 200) => {
    await db.waWebhookLog.update({ where: { id: log.id }, data: { result } });
    return NextResponse.json({ ok: status === 200, result }, { status });
  };

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return done("bad json", 400);
  }

  const parsed = parseFastrrCart(body);
  if ("error" in parsed) return done(`unparsed: ${parsed.error}`);
  const { cart } = parsed;

  try {
    const auto = await db.waAutomation.findUnique({ where: { brand_trigger: { brand, trigger: "abandoned_cart" } } });
    const cfg = JSON.parse(auto?.config || "{}");
    const code: string = cfg.steps?.[0]?.discountCode ?? cfg.discountCode ?? "";
    const r = await enqueueCartRecovery(brand, `fastrr:${cart.cartId}`, {
      phone: cart.phone,
      name: cart.name || "there",
      email: cart.email,
      bodyVars: [cart.name || "there", itemSummary(cart.itemTitles), code],
      buttonUrl: checkoutUrlSuffix(cart.checkoutUrl, requireStoreInfo(brand).domain),
    });
    return done(r.reason ? `not queued: ${r.reason}` : `queued ${r.queued} step(s) for cart ${cart.cartId}`);
  } catch (e) {
    console.error("[wa fastrr webhook]", e);
    return done(`error: ${e instanceof Error ? e.message : String(e)}`, 500);
  }
}
