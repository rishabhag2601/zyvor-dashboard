import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand, MissingBrandContextError } from "@/lib/activeStore";
import { getRtoPassbookSet } from "@/lib/rtoPassbook";
import type { StoreId } from "@/lib/stores";

// Shipment analytics — local DB aggregation, zero Shimozo/webparex API calls.
// Date filter is on orderDate ("shipments from this period"), not
// statusUpdatedAt.
//
// RTO classification is passbook-first: a shipment counts as RTO if EITHER
// its local tracking status says "rto" OR its Shipmozo orderId appears in
// the wallet passbook's RTO-deducted set (lib/rtoPassbook.ts — same source
// of truth as the RTO tab and P&L). Found live 2026-09-01: relying on local
// status alone undercounted RTO by 17 orders (13 still "undelivered"/NDR
// locally, 3 even showing "delivered") versus the passbook's 383 — tracking
// status lags the financial event, sometimes never catches up. Passbook
// membership wins whenever the two disagree, which is why this route fetches
// row-level shipments instead of GROUP BY: the reclassification needs a join
// against a JS-side Map that SQL can't express here. At Zyvor's volume
// (~1.5k shipments total) that's a single-digit-ms reduce, not a perf
// concern.
//
// Passbook entries with NO matching local Shipment row at all ("orphans" —
// e.g. a Custom-channel order Shopify/Shipmozo never linked) can't be placed
// in a date range (no orderDate) or a city (no pincode), so they're excluded
// from every section below but surfaced via summary.orphanRtoCount so the
// total is never silently short — same "banner, don't hide" pattern as the
// P&L RTO Fallback.

const STATUS_LABELS: Record<string, string> = {
  delivered: "Delivered",
  in_transit: "In Transit",
  out_for_delivery: "Out for Delivery",
  pickup_scheduled: "Pickup Scheduled",
  picked_up: "Picked Up",
  new_order: "New Order",
  pending: "Pending",
  cancelled: "Cancelled",
  undelivered: "NDR",
};

const MIN_VOLUME_FOR_RATE = 10; // cities below this shipment count are excluded from the RTO-rate ranking (small-sample noise)
const TOP_N = 10;

// Average Shipping Cost — EXACT same narration whitelist as P&L's "Shimozo
// Wallet Deduction" line (app/[store]/pnl/page.tsx SHIMOZO_WALLET_NARRATIONS)
// so the two reconcile. Keep byte-identical if either changes.
const SHIMOZO_WALLET_NARRATIONS = new Set(["order shipping amount deducted", "order rto amount deducted"]);

// ── Trend charts (cost / outcomes / delivery time) — Daily/Weekly/Monthly
// bucketing, IST calendar-date based. istCalendarDate() is the ONLY place
// the +5:30 offset is applied — every downstream helper (addDays, mondayOf,
// buildPeriods, ...) operates on the resulting "YYYY-MM-DD" string as plain
// UTC-midnight, so the offset never gets applied twice. ─────────────────────
type Granularity = "daily" | "weekly" | "monthly";

function istCalendarDate(d: Date): string {
  const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

function addDays(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function addMonths(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}

function mondayOf(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  return addDays(dateStr, day === 0 ? -6 : -(day - 1));
}

function periodKey(calendarDate: string, granularity: Granularity): string {
  if (granularity === "daily") return calendarDate;
  if (granularity === "weekly") return mondayOf(calendarDate);
  return calendarDate.slice(0, 7); // YYYY-MM
}

function periodLabel(key: string, granularity: Granularity): string {
  if (granularity === "monthly") {
    return new Date(`${key}-01T00:00:00.000Z`).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
  }
  const label = new Date(`${key}T00:00:00.000Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" });
  return granularity === "weekly" ? `Wk ${label}` : label;
}

// Every period key between start/end inclusive — trend charts show real
// zero/gap periods instead of silently skipping days with no shipments.
function buildPeriods(start: string, end: string, granularity: Granularity): string[] {
  const keys: string[] = [];
  if (granularity === "monthly") {
    let cur = `${start.slice(0, 7)}-01`;
    const last = `${end.slice(0, 7)}-01`;
    while (cur <= last) { keys.push(cur.slice(0, 7)); cur = addMonths(cur, 1); }
  } else if (granularity === "weekly") {
    let cur = mondayOf(start);
    const last = mondayOf(end);
    while (cur <= last) { keys.push(cur); cur = addDays(cur, 7); }
  } else {
    let cur = start;
    while (cur <= end) { keys.push(cur); cur = addDays(cur, 1); }
  }
  return keys;
}

interface PincodeAgg {
  pincode: string;
  total: number;
  delivered: number;
  rto: number;
}

// District-level rollup shown as "Top Cities" — see the city-analysis block
// below for why district (not raw pincode or the fragmenting consigneeCity
// string) is what "city" means here.
interface CityAgg {
  place: string; // district name, or "Unknown" for pincodes with no Pincode-table match
  state: string | null;
  total: number;
  delivered: number;
  rto: number;
  rate?: number;
}

export async function GET(req: NextRequest) {
  let brand: StoreId;
  try {
    brand = await getActiveBrand();
  } catch (err) {
    if (err instanceof MissingBrandContextError) {
      return NextResponse.json({ ok: false, error: "No active store selected — reload and pick a store." }, { status: 400 });
    }
    throw err;
  }

  try {
    const db = getDb(brand);

    const start = req.nextUrl.searchParams.get("start") ?? "2000-01-01";
    const end = req.nextUrl.searchParams.get("end") ?? new Date().toISOString().slice(0, 10);
    const gte = new Date(`${start}T00:00:00.000Z`);
    const lte = new Date(`${end}T23:59:59.999Z`);
    if (Number.isNaN(gte.getTime()) || Number.isNaN(lte.getTime())) {
      return NextResponse.json({ ok: false, error: `Invalid date range: ${start} → ${end}` }, { status: 400 });
    }
    const granularityParam = req.nextUrl.searchParams.get("granularity");
    const granularity: Granularity = granularityParam === "weekly" || granularityParam === "monthly" ? granularityParam : "daily";
    const baseWhere = { brand, provider: "shipmozo", orderDate: { gte, lte } } as const;

    // ── Passbook RTO set — source of truth, shared with the RTO tab/P&L ────
    const passbookSet = await getRtoPassbookSet(db, brand);
    const orphanRtoCount = [...passbookSet.keys()].length
      ? await db.shipment
          .findMany({ where: { brand, orderId: { in: [...passbookSet.keys()] } }, select: { orderId: true } })
          .then((matched: { orderId: string | null }[]) => {
            const matchedIds = new Set(matched.map((m) => m.orderId));
            return [...passbookSet.keys()].filter((id) => !matchedIds.has(id)).length;
          })
      : 0;

    // ── Row-level fetch for this range — reclassified per-row below ────────
    const shipmentRows = await db.shipment.findMany({
      where: baseWhere,
      select: { orderId: true, status: true, rtoDelivered: true, courier: true, consigneePinCode: true, orderDate: true, statusUpdatedAt: true },
    });

    interface ClassifiedRow {
      isRto: boolean;
      passbookHit: boolean;
      isDelivered: boolean;
      donutLabel: string;
      courier: string | null;
      consigneePinCode: string | null;
      orderDate: Date | null;
      statusUpdatedAt: Date | null;
    }

    const rows: ClassifiedRow[] = shipmentRows.map((s: { orderId: string | null; status: string; rtoDelivered: boolean; courier: string | null; consigneePinCode: string | null; orderDate: Date | null; statusUpdatedAt: Date | null }) => {
      const passbookHit = !!(s.orderId && passbookSet.has(s.orderId));
      const isRto = s.status === "rto" || passbookHit;
      const isDelivered = !isRto && s.status === "delivered";
      const rtoDelivered = s.status === "rto" && s.rtoDelivered; // passbook-only hits have no local RTO-leg status — bucketed as in-transit until tracking catches up
      const donutLabel = isRto ? (rtoDelivered ? "RTO Delivered" : "RTO In-Transit") : (STATUS_LABELS[s.status] ?? s.status);
      return { isRto, passbookHit, isDelivered, donutLabel, courier: s.courier, consigneePinCode: s.consigneePinCode, orderDate: s.orderDate, statusUpdatedAt: s.statusUpdatedAt };
    });

    const totalShipments = rows.length;

    // ── 1. Status donut ──────────────────────────────────────────────────
    const donutMap = new Map<string, number>();
    for (const r of rows) donutMap.set(r.donutLabel, (donutMap.get(r.donutLabel) ?? 0) + 1);
    const donut = [...donutMap.entries()].map(([label, count]) => ({ label, count, pct: totalShipments ? (count / totalShipments) * 100 : 0 })).sort((a, b) => b.count - a.count);

    const deliveredCount = rows.filter((r) => r.isDelivered).length;
    const rtoCount = rows.filter((r) => r.isRto).length;
    const ndrCount = donutMap.get("NDR") ?? 0;

    // ── 1b. Courier performance ─────────────────────────────────────────
    interface CourierAgg { courier: string; shipped: number; delivered: number; rto: number; inTransit: number; other: number }
    const IN_TRANSIT_LABELS = new Set(["In Transit", "Out for Delivery", "Picked Up", "Pickup Scheduled", "New Order"]);
    const courierMap = new Map<string, CourierAgg>();
    let unassignedCount = 0;
    for (const r of rows) {
      if (!r.courier) { unassignedCount++; continue; }
      const e = courierMap.get(r.courier) ?? { courier: r.courier, shipped: 0, delivered: 0, rto: 0, inTransit: 0, other: 0 };
      e.shipped += 1;
      if (r.isDelivered) e.delivered += 1;
      else if (r.isRto) e.rto += 1;
      else if (IN_TRANSIT_LABELS.has(r.donutLabel)) e.inTransit += 1;
      else e.other += 1;
      courierMap.set(r.courier, e);
    }

    const COURIER_MIN_VOLUME = 20;
    const courierPerformance = [...courierMap.values()]
      .map((c) => ({
        ...c,
        deliveredPct: c.shipped ? (c.delivered / c.shipped) * 100 : 0,
        rtoPct: c.shipped ? (c.rto / c.shipped) * 100 : 0,
        deliveryRate: c.shipped ? (c.delivered / c.shipped) * 100 : 0,
        rtoRate: c.shipped ? (c.rto / c.shipped) * 100 : 0,
        lowVolume: c.shipped < COURIER_MIN_VOLUME,
      }))
      .sort((a, b) => b.shipped - a.shipped);

    const rankable = courierPerformance.filter((c) => !c.lowVolume);
    const bestCourier = rankable.length ? [...rankable].sort((a, b) => a.rtoRate - b.rtoRate || b.deliveryRate - a.deliveryRate)[0].courier : null;
    const worstCourier = rankable.length ? [...rankable].sort((a, b) => b.rtoRate - a.rtoRate || a.deliveryRate - b.deliveryRate)[0].courier : null;

    // ── 1c. Trend charts (cost / outcomes / delivery time) — all bucketed by
    // orderDate (same date basis as the rest of this route) at the requested
    // granularity. periods[] spans the full range so gaps render honestly
    // (null/zero, never fabricated). ───────────────────────────────────────
    const periods = buildPeriods(start, end, granularity);

    // Average Shipping Cost trend + headline — sourced from the real wallet
    // passbook (WalletTransaction, same rows as P&L's "Shimozo Wallet
    // Deduction" line), NOT Shipment.shippingCost. shippingCost is captured
    // once at push-order time and is sparse/stale (last-30d default: 71/926
    // rows had a value, none after ~16 Aug — found live 2026-09-10, chart
    // silently stopped mid-range). The passbook is kept current by the same
    // 5-min sync cron's Stage 5 (scripts/sync-zyvor.mjs syncPassbook), so it
    // runs to today. Keyed PURELY by txnDate — the day the deduction posts —
    // deliberately not attributed back to orderDate/ship date, per spec.
    // amount is signed (debits negative); abs() for cost magnitude.
    // No SQL gte/lte here (unlike orderDate elsewhere in this route) —
    // deliberately filtered in JS by IST CALENDAR date string below, to
    // byte-match P&L's own filtering (sumByDateInRange keyed by
    // toISTDate(txnDate), no DB-level date filter at all — see
    // app/[store]/pnl/page.tsx). A `gte`/`lte` window in UTC absolute time
    // disagrees with an IST-calendar-date window by up to 5.5h at the
    // range edges, which silently dropped/added a transaction at the
    // boundary and broke reconciliation with P&L (found live 2026-09-10).
    const walletRows = await db.walletTransaction.findMany({
      where: { brand },
      select: { txnDate: true, narration: true, amount: true },
    });
    const costByPeriod = new Map<string, { sum: number; count: number }>();
    let costSum = 0, costCount = 0;
    for (const w of walletRows as { txnDate: Date; narration: string; amount: number }[]) {
      const norm = (w.narration || "").trim().toLowerCase();
      if (!SHIMOZO_WALLET_NARRATIONS.has(norm)) continue;
      const calDate = istCalendarDate(w.txnDate);
      if (calDate < start || calDate > end) continue;
      const mag = Math.abs(w.amount);
      costSum += mag; costCount += 1;
      const key = periodKey(calDate, granularity);
      const e = costByPeriod.get(key) ?? { sum: 0, count: 0 };
      e.sum += mag; e.count += 1;
      costByPeriod.set(key, e);
    }
    const costTrend = periods.map((key) => {
      const e = costByPeriod.get(key);
      return { period: key, label: periodLabel(key, granularity), avgCost: e && e.count ? e.sum / e.count : null, count: e?.count ?? 0 };
    });

    // Delivery outcomes trend (+ RTO rate). Delivered/In Transit/Other are
    // status snapshots with no real "event date" of their own, so they stay
    // bucketed by orderDate, same as the rest of this route. RTO is
    // different: it IS a dated financial event (the passbook deduction), and
    // P&L buckets it by that event's txnDate (IST), not by the underlying
    // order's orderDate — an order placed weeks ago can go RTO today, and
    // P&L counts that RTO today. Bucketing RTO by orderDate here (the old
    // behavior) meant a fresh RTO on an older order silently landed in a
    // past period instead of today, making today/yesterday show 0 RTO while
    // P&L showed real RTO for those days (found live 2026-09-10).
    // Fix: RTO count comes from passbookSet (same Map the rest of this route
    // already uses for RTO membership) keyed by its eventDate — the earliest
    // "Order RTO amount Deducted" txnDate, already IST-converted and
    // refund-netted in lib/rtoPassbook.ts, byte-identical to P&L's source.
    // This also naturally includes passbook "orphan" RTOs (no matching
    // Shipment row) in the trend, since they still have a real eventDate,
    // even though they're excluded from every orderDate/pincode-based
    // section elsewhere in this route.
    // Consequence: RTO now lives on a different date axis than the other
    // three series, so a period's stack total is delivered+rto+inTransit
    // +other from THEIR respective bases, not a single "orders placed this
    // day" cohort — the two counts are not meant to reconcile row-for-row,
    // only the RTO series itself is guaranteed to reconcile with P&L.
    interface OutcomeAgg { delivered: number; inTransit: number; other: number }
    const outcomeByPeriod = new Map<string, OutcomeAgg>();
    for (const r of rows) {
      if (!r.orderDate || r.passbookHit) continue; // passbook RTOs counted separately below, by eventDate
      const key = periodKey(istCalendarDate(r.orderDate), granularity);
      const e = outcomeByPeriod.get(key) ?? { delivered: 0, inTransit: 0, other: 0 };
      if (r.isDelivered) e.delivered += 1;
      else if (IN_TRANSIT_LABELS.has(r.donutLabel)) e.inTransit += 1;
      else e.other += 1; // includes local-status-only "rto" rows with no passbook entry yet — not confirmed as RTO for this chart, but not delivered/in-transit either
      outcomeByPeriod.set(key, e);
    }
    const rtoByPeriod = new Map<string, number>();
    for (const entry of passbookSet.values()) {
      if (entry.eventDate < start || entry.eventDate > end) continue;
      const key = periodKey(entry.eventDate, granularity);
      rtoByPeriod.set(key, (rtoByPeriod.get(key) ?? 0) + 1);
    }
    const outcomeTrend = periods.map((key) => {
      const e = outcomeByPeriod.get(key) ?? { delivered: 0, inTransit: 0, other: 0 };
      const rto = rtoByPeriod.get(key) ?? 0;
      const total = e.delivered + rto + e.inTransit + e.other;
      return { period: key, label: periodLabel(key, granularity), delivered: e.delivered, rto, inTransit: e.inTransit, other: e.other, total, rtoRatePct: total ? (rto / total) * 100 : 0 };
    });

    // Delivery time trend + headline — days from order placement (orderDate)
    // to the delivered scan. ShipmentTrackingEvent (per-scan history) was
    // tried first and rejected: the 5-min sync cron
    // (scripts/sync-zyvor.mjs Stage 4) only ever writes the Shipment row's
    // own status/statusUpdatedAt columns from track-order's current_status —
    // it never persists scan_detail into ShipmentTrackingEvent. That table
    // only gets rows from the public /track page's live-fallback path and a
    // one-time historical backfill, so for a normal recent range essentially
    // 0 delivered orders had a matching scan pair (verified live: 0/401 on
    // the last-30d default). statusUpdatedAt, by contrast, IS the courier's
    // real status_time for the shipment's CURRENT (delivered) status — see
    // sync-zyvor.mjs's `statusTime = d.status_time ? new Date(d.status_time)
    // : ...` — and is written on every poll for every shipment, so coverage
    // is ~100% (verified 405/405 live). Basis is "order to delivered", not
    // strictly "dispatch to delivered" — courier pickup timestamps aren't
    // reliably available at scale, and orderDate is this route's own
    // established date basis elsewhere (see file header).
    const deliveredRows = rows.filter((r) => r.isDelivered && r.orderDate);
    const deliveryTimeByPeriod = new Map<string, { sum: number; count: number }>();
    let deliveryDaysSum = 0, deliveryDaysCount = 0;
    for (const r of deliveredRows) {
      if (!r.statusUpdatedAt) continue; // no dated delivered event — excluded, not guessed
      const days = (r.statusUpdatedAt.getTime() - r.orderDate!.getTime()) / 86400000;
      if (days < 0) continue; // bad data (delivered timestamp before order placed) — excluded
      deliveryDaysSum += days; deliveryDaysCount += 1;
      const key = periodKey(istCalendarDate(r.orderDate!), granularity);
      const e = deliveryTimeByPeriod.get(key) ?? { sum: 0, count: 0 };
      e.sum += days; e.count += 1;
      deliveryTimeByPeriod.set(key, e);
    }
    const deliveryTimeTrend = periods.map((key) => {
      const e = deliveryTimeByPeriod.get(key);
      return { period: key, label: periodLabel(key, granularity), avgDays: e && e.count ? e.sum / e.count : null, count: e?.count ?? 0 };
    });

    // ── 2. City analysis — grouped by PINCODE first (accurate; the raw
    // consigneeCity string fragments: "Bengaluru" vs "Bangalore"), then
    // rolled up to DISTRICT via the Pincode reference table (scripts/
    // import-pincodes.mjs) for display: a city/metro is made of many
    // pincodes, and "Top Cities" should show one combined "Mumbai" row, not
    // 40 near-identical pincode rows. Pincodes with no Pincode-table match
    // are summed into a single "Unknown" bucket so totals still reconcile —
    // nothing is dropped. Shipments with no pincode at all are excluded from
    // this section only (still counted in the summary above). ─────────────
    const pinAgg = new Map<string, PincodeAgg>();
    for (const r of rows) {
      const pin = r.consigneePinCode;
      if (!pin || !pin.trim()) continue;
      const e = pinAgg.get(pin) ?? { pincode: pin, total: 0, delivered: 0, rto: 0 };
      e.total += 1;
      if (r.isDelivered) e.delivered += 1;
      if (r.isRto) e.rto += 1;
      pinAgg.set(pin, e);
    }
    const allPincodes = [...pinAgg.values()];

    const distinctPincodes = allPincodes.map((p) => p.pincode);
    const placeRows = distinctPincodes.length
      ? await db.pincode.findMany({ where: { pincode: { in: distinctPincodes } }, select: { pincode: true, district: true, state: true } })
      : [];
    const placeByPincode = new Map(placeRows.map((p: { pincode: string; district: string; state: string }) => [p.pincode, { district: p.district, state: p.state }]));

    const UNKNOWN_PLACE = "Unknown";
    const cityAgg = new Map<string, CityAgg>();
    for (const p of allPincodes) {
      const match = placeByPincode.get(p.pincode);
      const key = match ? `${match.district}::${match.state}` : UNKNOWN_PLACE;
      const e = cityAgg.get(key) ?? { place: match?.district ?? UNKNOWN_PLACE, state: match?.state ?? null, total: 0, delivered: 0, rto: 0 };
      e.total += p.total;
      e.delivered += p.delivered;
      e.rto += p.rto;
      cityAgg.set(key, e);
    }
    const allCities = [...cityAgg.values()];

    const topDelivered = [...allCities].sort((a, b) => b.delivered - a.delivered).filter((c) => c.delivered > 0).slice(0, TOP_N);
    const topRto = [...allCities].sort((a, b) => b.rto - a.rto).filter((c) => c.rto > 0).slice(0, TOP_N);
    const topRtoRate = [...allCities]
      .filter((c) => c.total >= MIN_VOLUME_FOR_RATE)
      .map((c) => ({ ...c, rate: c.rto / c.total }))
      .sort((a, b) => b.rate - a.rate)
      .slice(0, TOP_N);

    return NextResponse.json({
      ok: true,
      range: { start, end },
      granularity,
      summary: {
        totalShipments,
        deliveredCount,
        deliveredPct: totalShipments ? (deliveredCount / totalShipments) * 100 : 0,
        rtoCount,
        rtoPct: totalShipments ? (rtoCount / totalShipments) * 100 : 0,
        ndrCount,
        orphanRtoCount, // passbook RTOs with no local Shipment match at all — not counted above, not dropped either
      },
      costMetrics: {
        avgCost: costCount ? costSum / costCount : null,
        count: costCount,
        totalCost: costSum, // reconciles against P&L's Shimozo Wallet Deduction for the same range (same source, same narration whitelist)
        trend: costTrend,
      },
      deliveryTimeMetrics: {
        avgDays: deliveryDaysCount ? deliveryDaysSum / deliveryDaysCount : null,
        count: deliveryDaysCount,
        excluded: deliveredRows.length - deliveryDaysCount, // delivered orders with no dated statusUpdatedAt (or a bad/negative diff)
        trend: deliveryTimeTrend,
      },
      outcomeTrend,
      donut,
      couriers: {
        rows: courierPerformance,
        minVolume: COURIER_MIN_VOLUME,
        bestCourier,
        worstCourier,
        unassignedCount,
      },
      cities: {
        topDelivered,
        topRto,
        topRtoRate,
        minVolumeForRate: MIN_VOLUME_FOR_RATE,
        pincodesWithData: allPincodes.length,
        citiesWithData: allCities.length,
      },
    });
  } catch (err) {
    console.error("shipmozo/report failed:", err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Failed to compute report" }, { status: 500 });
  }
}
