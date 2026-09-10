import { NextResponse } from "next/server";
import { WEBPAREX_BASE, getWebparexToken, webparexFetch, WEBPAREX_PRIORITY } from "../../webparex-client";

// "Sync Shopify" button — triggers Shimozo's own channel-sync, which pulls
// new orders from the connected Shopify store INTO Shimozo (the manual-panel
// step this automates: panel.shipmozo.com → Orders → Sync). Captured live
// from the panel's own webpack bundle: GET /customer/channel/sync?from=WEB&_t=<ms>,
// same host/auth/headers as every other webparex call. This does NOT import
// anything into our own DB — new Shopify orders land as local Shipment rows
// automatically via scripts/sync-zyvor.mjs's 5-min cron (importNewShipments).
const WEBPAREX_CHANNEL_SYNC_ENDPOINT = "/customer/channel/sync";

interface WebparexChannelSyncResponse {
  result?: string;
  status?: string;
  message?: string;
  // Confirmed live 2026-09-03: {"result":"1","message":"Order Synchronization
  // Started","data":[]} — this kicks off an async job on Shimozo's side, it
  // does NOT return a synced-order count or list. `synced_count` is a
  // defensive fallback in case Shimozo's response shape ever adds one; `data`
  // is deliberately NOT used as a count source since it's always [] today.
  synced_count?: number;
  data?: unknown;
}

export async function POST() {
  let token: string;
  try {
    token = await getWebparexToken();
  } catch (e) {
    return NextResponse.json({ error: "not_configured", message: e instanceof Error ? e.message : String(e) }, { status: 503 });
  }

  const params = new URLSearchParams({ from: "WEB", _t: String(Date.now()) });
  try {
    const resp = await webparexFetch<WebparexChannelSyncResponse>(
      `${WEBPAREX_BASE}${WEBPAREX_CHANNEL_SYNC_ENDPOINT}?${params.toString()}`,
      { method: "GET" },
      token,
      { priority: WEBPAREX_PRIORITY.HIGH }
    );
    if (resp.result === "0" || (resp.status && resp.status !== "SUCCESS" && resp.status !== "1")) {
      return NextResponse.json({ error: "channel_sync_failed", message: resp.message ?? "Shimozo channel sync failed" }, { status: 502 });
    }
    return NextResponse.json({ ok: true, message: resp.message ?? "Shopify orders synced to Shimozo", count: resp.synced_count ?? null });
  } catch (e) {
    return NextResponse.json({ error: "webparex_fetch_failed", message: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
