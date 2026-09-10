import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getWaConfig, getWaSettingsForUi, saveWaSettings } from "@/lib/whatsapp/config";

// Read WA credentials (secrets masked) + derived status for the settings tab.
export async function GET() {
  const brand = await getActiveBrand();
  const [settings, cfg] = await Promise.all([getWaSettingsForUi(brand), getWaConfig(brand)]);
  return NextResponse.json({
    settings,
    configured: cfg.configured,
    mode: cfg.configured ? "live" : "mock",
  });
}

export async function PUT(req: NextRequest) {
  const brand = await getActiveBrand();
  const body: Record<string, string> = await req.json();
  await saveWaSettings(brand, body);
  const cfg = await getWaConfig(brand);
  return NextResponse.json({ ok: true, configured: cfg.configured, mode: cfg.configured ? "live" : "mock" });
}
