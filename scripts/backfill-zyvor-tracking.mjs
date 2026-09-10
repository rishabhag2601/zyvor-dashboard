#!/usr/bin/env node
// One-time backfill for Zyvor: call Track-Order for every existing Shipment
// with an AWB (populates ShipmentTrackingEvent + refreshes status/expectedDelivery),
// and seed ShipmozoReturnReason from Get-Return-Reason.
// Usage: node scripts/backfill-zyvor-tracking.mjs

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
  console.log("=== Track-Order backfill for zyvor shipments ===");
  const shipments = await zyvorDb.shipment.findMany({
    where: { brand: "zyvor", awbNumber: { not: null } },
  });
  console.log(`${shipments.length} shipments have an AWB.`);

  let tracked = 0;
  let eventsWritten = 0;
  let failed = 0;
  for (const s of shipments) {
    try {
      const resp = await smGet(`/track-order?awb_number=${encodeURIComponent(s.awbNumber)}`);
      if (resp.result !== "1" || !resp.data) {
        failed++;
        continue;
      }
      const data = resp.data;
      if (data.order_id) {
        await zyvorDb.shipment.updateMany({
          where: { orderId: data.order_id },
          data: {
            status: data.current_status ? normalizeStatus(data.current_status) : undefined,
            expectedDelivery: data.expected_delivery_date ? new Date(data.expected_delivery_date) : undefined,
            statusUpdatedAt: new Date(),
          },
        });
        const scans = data.scan_detail ?? [];
        for (const sc of scans) {
          await zyvorDb.shipmentTrackingEvent.create({
            data: {
              brand: "zyvor",
              orderId: data.order_id,
              awbNumber: data.awb_number ?? s.awbNumber,
              eventTime: sc.date ?? null,
              status: sc.status ?? null,
              location: sc.location ?? null,
              remark: sc.remark ?? null,
              raw: JSON.stringify(sc),
            },
          });
          eventsWritten++;
        }
      }
      tracked++;
    } catch {
      failed++;
    }
    if (tracked % 50 === 0 && tracked > 0) console.log(`  ${tracked}/${shipments.length}...`);
  }
  console.log(`Tracked ${tracked} shipments, wrote ${eventsWritten} tracking events, ${failed} failed/no-match.\n`);

  console.log("=== Seeding ShipmozoReturnReason cache for zyvor ===");
  const resp = await smGet("/get-return-reason");
  if (resp.result === "1" && Array.isArray(resp.data)) {
    // Live API returns `name`, despite the PDF documenting `title`.
    for (const r of resp.data) {
      await zyvorDb.shipmozoReturnReason.upsert({
        where: { brand_shipmozoId: { brand: "zyvor", shipmozoId: r.id } },
        create: { brand: "zyvor", shipmozoId: r.id, title: r.name },
        update: { title: r.name },
      });
    }
    console.log(`Seeded ${resp.data.length} return reasons.`);
  } else {
    console.log("get-return-reason failed:", resp.message);
  }

  await zyvorDb.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
