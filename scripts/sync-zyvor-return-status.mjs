#!/usr/bin/env node
// Fix statusUpdatedAt (was wall-clock-stamped by the earlier tracking backfill,
// not Shipmozo's real status_time) and rtoDelivered (delivered-to-origin vs
// still-in-transit) for every Zyvor RTO/return_initiated shipment. Mirrors the
// logic in app/api/shipmozo/shipments/sync/route.ts, run directly against
// zyvor.db (no auth/session needed).
// Usage: node scripts/sync-zyvor-return-status.mjs

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";

const __dirname = dirname(fileURLToPath(import.meta.url));

const env = {};
for (const line of readFileSync(join(__dirname, "../.env.local"), "utf8").split("\n")) {
  const m = line.match(/^([^#=]+)=(.*)$/);
  if (m) env[m[1].trim()] = m[2].trim();
}

const SM_PUBLIC = env.ZYVOR_SHIPMOZO_PUBLIC_KEY;
const SM_PRIVATE = env.ZYVOR_SHIPMOZO_PRIVATE_KEY;
const SM_BASE = "https://shipping-api.com/app/api/v1";

const zyvorDb = new PrismaClient({
  adapter: new PrismaLibSql({ url: `file:${join(__dirname, "../prisma/zyvor.db")}` }),
});

// WAL + busy_timeout — this bypasses lib/db.ts's getDb() (raw PrismaClient,
// run standalone from cron), so it must set its own pragmas or risk
// SQLITE_BUSY against the always-running app process or the other zyvor.db
// cron scripts. busy_timeout is per-connection, must run on this connection.
const SQLITE_BUSY_TIMEOUT_MS = 5000;
async function applyPragmas() {
  try {
    await zyvorDb.$executeRawUnsafe("PRAGMA journal_mode=WAL;");
    await zyvorDb.$executeRawUnsafe(`PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS};`);
  } catch (err) {
    console.error("[sync-zyvor-return-status] failed to apply PRAGMAs (journal_mode/busy_timeout):", err instanceof Error ? err.message : err);
  }
}
await applyPragmas();

async function smGet(path) {
  const res = await fetch(`${SM_BASE}${path}`, {
    method: "GET",
    headers: { "Content-Type": "application/json", "public-key": SM_PUBLIC, "private-key": SM_PRIVATE },
  });
  return res.json();
}

const RTO = ["rto"];
const DELIVERED = ["delivered"];
function normalizeStatus(raw) {
  if (!raw) return "pending";
  const lower = raw.toLowerCase();
  if (RTO.some((s) => lower.includes(s))) return "rto";
  if (DELIVERED.some((s) => lower === s)) return "delivered";
  if (lower.includes("out for delivery") || lower.includes("out_for_delivery")) return "out_for_delivery";
  if (lower.includes("transit")) return "in_transit";
  if (lower.includes("pickup pending") || lower === "scheduled") return "pickup_scheduled";
  if (lower.includes("pickup scheduled") || lower.includes("pickup_scheduled")) return "pickup_scheduled";
  if (lower.includes("picked") || lower.includes("rider assigned")) return "picked_up";
  if (lower.includes("cancel")) return "cancelled";
  return lower.replace(/\s+/g, "_");
}

async function main() {
  const shipments = await zyvorDb.shipment.findMany({
    where: { brand: "zyvor", status: { in: ["rto", "return_initiated"] }, awbNumber: { not: null } },
  });
  console.log(`${shipments.length} return shipments to sync.`);

  let updated = 0;
  let rtoDeliveredCount = 0;
  let failed = 0;
  for (const s of shipments) {
    try {
      const track = await smGet(`/track-order?awb_number=${encodeURIComponent(s.awbNumber)}`);
      if (track.result !== "1" || !track.data) {
        failed++;
        continue;
      }
      const d = track.data;
      const status = normalizeStatus(d.current_status) || s.status;
      const rawLower = (d.current_status ?? "").toLowerCase();
      const rtoDelivered = rawLower.includes("rto") && rawLower.includes("delivered");
      const statusTime = d.status_time ? new Date(d.status_time) : null;

      await zyvorDb.shipment.update({
        where: { id: s.id },
        data: {
          status,
          rtoDelivered,
          statusUpdatedAt: statusTime ?? s.statusUpdatedAt,
          expectedDelivery: d.expected_delivery_date ? new Date(d.expected_delivery_date) : s.expectedDelivery,
        },
      });
      updated++;
      if (rtoDelivered) rtoDeliveredCount++;
    } catch {
      failed++;
    }
    if (updated % 50 === 0 && updated > 0) console.log(`  ${updated}/${shipments.length}...`);
  }
  console.log(`Updated ${updated} shipments (${rtoDeliveredCount} delivered-to-origin, ${updated - rtoDeliveredCount} still in transit), ${failed} failed.`);

  await zyvorDb.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
