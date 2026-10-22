import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { triggerChannelSync, PanelSyncError } from "../../panel-sync";

// "Sync Shopify" button: starts Shimozo's own Shopify → Shimozo order sync
// (panel.shipmozo.com → Orders → Sync). Logic in ../../panel-sync.ts.
export async function POST() {
  const brand = await getActiveBrand();
  if (brand !== "zyvor" && brand !== "towish") {
    return NextResponse.json({ error: "not_configured", message: `No Shipmozo panel account for ${brand}` }, { status: 503 });
  }
  try {
    const r = await triggerChannelSync(brand);
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    if (e instanceof PanelSyncError) return NextResponse.json({ error: e.code, message: e.message }, { status: e.code === "not_configured" ? 503 : 502 });
    throw e;
  }
}
