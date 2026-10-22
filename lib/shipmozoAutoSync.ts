import { getDb, mainDb } from "@/lib/db";
import { triggerChannelSync, syncShipmentsFromPanel, PanelSyncError, type PanelSyncResult } from "@/app/api/shipmozo/panel-sync";
import type { PanelBrand } from "@/app/api/shipmozo/webparex-client";

// Unattended "Sync Shopify" + "Sync Shimozo" (2026-10-22, owner request).
// New orders used to reach the dashboard only after staff pressed both
// buttons: scripts/sync-zyvor.mjs Stage 3 creates a blank Shipment row for a
// new Shopify order, but nothing filled it (no orderId, payment type, COD
// amount or AWB; Stage 4 only tracks rows with an AWB). Blank rows are not
// in the AI Calling queue, so new COD orders were not called while nobody
// was at the dashboard (#4258-#4268 on 2026-10-22).
//
// Every run (scripts/shipmozo-auto-sync-cron.mjs, every 5 min), per brand:
// 1. start the panel's Shopify → Shipmozo order sync (an async job there);
// 2. wait CHANNEL_SETTLE_MS for it to bring the new orders in;
// 3. run the Sync Shimozo update for orders of the last SINCE_DAYS days.
// An order the panel has not taken in yet is filled on the next run.
// Kill switch per brand: Setting("{brand}:shipmozo_auto_sync_enabled") =
// "false" (mainDb).

const BRANDS: PanelBrand[] = ["zyvor", "towish"];
const CHANNEL_SETTLE_MS = 45_000;
// Older rows that already have an AWB keep moving through Stage 4 tracking;
// this window covers new orders and the pre-AWB states (new order, pickup
// pending) that only the panel reports.
const SINCE_DAYS = 10;

export interface BrandAutoSync {
  brand: PanelBrand;
  disabled?: boolean;
  channel?: { ok: boolean; message: string };
  panel?: PanelSyncResult;
  blankBefore?: number;
  blankAfter?: number;
  error?: string;
}

export interface ShipmozoAutoSyncResult {
  ok: boolean;
  brands: BrandAutoSync[];
  elapsedMs: number;
}

async function isEnabled(brand: PanelBrand): Promise<boolean> {
  const flag = await mainDb.setting.findUnique({ where: { key: `${brand}:shipmozo_auto_sync_enabled` } });
  return flag?.value !== "false";
}

// Rows of the window still missing the Shipmozo order id (the blank rows).
async function countBlank(brand: PanelBrand): Promise<number> {
  return getDb(brand).shipment.count({
    where: { brand, provider: "shipmozo", orderId: null, orderDate: { gte: new Date(Date.now() - SINCE_DAYS * 86400_000) } },
  });
}

const errText = (e: unknown) => (e instanceof PanelSyncError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e));

export async function runShipmozoAutoSync(): Promise<ShipmozoAutoSyncResult> {
  const t0 = Date.now();
  const results: BrandAutoSync[] = [];
  for (const brand of BRANDS) {
    if (!(await isEnabled(brand))) results.push({ brand, disabled: true });
    else results.push({ brand });
  }
  const active = results.filter((r) => !r.disabled);

  for (const r of active) {
    try {
      const c = await triggerChannelSync(r.brand);
      r.channel = { ok: true, message: c.message };
    } catch (e) {
      // Still run the panel update: it fills rows for orders the panel
      // already has, whether or not this trigger worked.
      r.channel = { ok: false, message: errText(e) };
    }
  }
  if (active.some((r) => r.channel?.ok)) await new Promise((res) => setTimeout(res, CHANNEL_SETTLE_MS));

  for (const r of active) {
    try {
      r.blankBefore = await countBlank(r.brand);
      r.panel = await syncShipmentsFromPanel(r.brand, { sinceDays: SINCE_DAYS });
      r.blankAfter = await countBlank(r.brand);
    } catch (e) {
      r.error = errText(e);
    }
  }

  const ok = active.every((r) => r.channel?.ok && !r.error && (r.panel?.failed ?? 0) === 0);
  return { ok, brands: results, elapsedMs: Date.now() - t0 };
}
