import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { syncShipmentsFromPanel, PanelSyncError } from "../../panel-sync";

// "Sync Shimozo" button: full panel → dashboard sync for the active brand.
// The logic lives in ../../panel-sync.ts (shared with lib/shipmozoAutoSync.ts).
export async function POST() {
  const brand = await getActiveBrand();
  if (brand !== "zyvor" && brand !== "towish") {
    return NextResponse.json({ error: "not_configured", message: `No Shipmozo panel account for ${brand}` }, { status: 503 });
  }
  try {
    return NextResponse.json(await syncShipmentsFromPanel(brand));
  } catch (e) {
    if (e instanceof PanelSyncError) return NextResponse.json({ error: e.code, message: e.message }, { status: e.code === "not_configured" ? 503 : 502 });
    throw e;
  }
}
