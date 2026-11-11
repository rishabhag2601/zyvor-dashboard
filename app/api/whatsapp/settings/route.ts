import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getFastrrWebhookSecret, getWaConfig, getWaSettingsForUi, saveWaSettings } from "@/lib/whatsapp/config";

// Read WA credentials (secrets masked) + derived status for the settings tab,
// plus the webhook addresses to paste into Meta and Fastrr.
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const [settings, cfg, fastrrSecret] = await Promise.all([
    getWaSettingsForUi(brand),
    getWaConfig(brand),
    getFastrrWebhookSecret(brand, true),
  ]);
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "";
  const base = `https://${host}`;
  return NextResponse.json({
    settings,
    configured: cfg.configured,
    mode: cfg.configured ? "live" : "mock",
    appSecretSet: !!cfg.appSecret,
    webhooks: {
      meta: `${base}/api/whatsapp/webhook/meta`,
      shopify: `${base}/api/whatsapp/webhook/shopify`,
      fastrr: `${base}/api/whatsapp/webhook/fastrr?brand=${brand}`,
      fastrrAuthHeader: `Bearer ${fastrrSecret}`,
    },
  });
}

export async function PUT(req: NextRequest) {
  const brand = await getActiveBrand();
  const body: Record<string, string> = await req.json();
  await saveWaSettings(brand, body);
  const cfg = await getWaConfig(brand);
  return NextResponse.json({ ok: true, configured: cfg.configured, mode: cfg.configured ? "live" : "mock" });
}
