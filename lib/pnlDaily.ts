import { toISTDate } from "@/lib/format";
import { RTO_PACKAGING_COST, RTO_FALLBACK_SELLING_PRICE } from "@/lib/constants";
import { makeOrderCostCalc, getRentalCosts, getAdvertisingExtras, getAIModelCosts, type ProductCostEntry } from "@/lib/costs";
import type { ShopifyOrder } from "@/lib/shopify";

// Day-by-day P&L figures shared by the P&L page's "Daily Net Profit / Loss"
// chart and Analytics → Sales, Profit & RTO trend (2026-09-30). Both pages
// must show the same profit for the same day, so the formula lives here only.

export interface PnlWalletTx {
  txnDate: string;
  orderId: string | null;
  narration: string;
  category: "FORWARD_SHIPPING" | "RTO_SHIPPING" | "CANCEL_REFUND" | "OTHER";
  amount: number; // signed
}

export interface PnlShipment {
  trackingId: string | null;
  shopifyOrderName: string | null;
  status: string;
}

const RTO_DEDUCTED_NARRATION = "order rto amount deducted";
const RTO_REFUND_NARRATION = "order rto amount refund";
const TXN_FEE_RATE = 0.035; // 3.5% of order value (gross, inc-GST), charged per order

// RTO events from the passbook, the single source of truth for RTO: an order
// is RTO on the date of its earliest "Order RTO amount Deducted" row.
// Duplicate rows for one orderId count once. An order whose "Order Rto Amount
// Refund" rows fully offset its deductions is dropped entirely.
export function rtoEventsFromPassbook(walletTx: PnlWalletTx[]) {
  const deductedByOrderId = new Map<string, { totalDeducted: number; rowCount: number; earliestDate: string }>();
  for (const t of walletTx) {
    if ((t.narration ?? "").trim().toLowerCase() !== RTO_DEDUCTED_NARRATION || !t.orderId) continue;
    const date = toISTDate(t.txnDate);
    const mag = Math.abs(t.amount);
    const existing = deductedByOrderId.get(t.orderId);
    if (existing) {
      existing.totalDeducted += mag;
      existing.rowCount += 1;
      if (date < existing.earliestDate) existing.earliestDate = date;
    } else {
      deductedByOrderId.set(t.orderId, { totalDeducted: mag, rowCount: 1, earliestDate: date });
    }
  }
  let duplicateOrderCount = 0;
  for (const v of deductedByOrderId.values()) if (v.rowCount > 1) duplicateOrderCount++;

  const refundedByOrderId = new Map<string, number>();
  for (const t of walletTx) {
    if ((t.narration ?? "").trim().toLowerCase() !== RTO_REFUND_NARRATION || !t.orderId) continue;
    refundedByOrderId.set(t.orderId, (refundedByOrderId.get(t.orderId) ?? 0) + Math.abs(t.amount));
  }
  let refundedOrderCount = 0, droppedByNettingCount = 0;
  const events: { trackingId: string; eventDate: string }[] = [];
  for (const [trackingId, info] of deductedByOrderId) {
    const refunded = refundedByOrderId.get(trackingId) ?? 0;
    if (refunded > 0) {
      refundedOrderCount++;
      if (info.totalDeducted - refunded <= 0) { droppedByNettingCount++; continue; }
    }
    events.push({ trackingId, eventDate: info.earliestDate });
  }
  return { events, duplicateOrderCount, refundedOrderCount, droppedByNettingCount };
}

export interface DailyPnlRow {
  date: string;
  sales: number;          // order value of every non-cancelled order placed that day (RTO'd ones included)
  orders: number;         // count of those orders
  activeOrders: number;   // orders excluding cancelled and RTO'd ones
  activeRevenue: number;  // order value of those orders (the profit base)
  adSpend: number;        // Meta spend + that day's share of fixed ad extras
  varCosts: number;       // COGS, shipping and txn fees of active orders + RTO shipping - RTO packaging recovered - cancel refunds
  profit: number;         // net profit / loss, same formula as the P&L page's daily chart
  rtoCount: number;       // RTOs dated that day (passbook)
  rtoValue: number;       // order value of those RTOs (₹700 fallback when the order can't be priced)
}

export interface DailyPnlInput {
  store: string;
  dates: string[];                          // IST YYYY-MM-DD, one row per date, in this order
  daysInMonth: number;                      // fixed monthly costs are spread over this many days
  orders: ShopifyOrder[];                   // orders placed on those dates (others are ignored)
  metaSpendByDate: Record<string, number>;
  shipments: PnlShipment[];
  walletTx: PnlWalletTx[];
  productCosts: ProductCostEntry[];
  settings: Record<string, string>;
  orderPriceByName: Map<string, { totalPrice: number }>; // full order history, to price RTOs of older orders
}

export function dailyPnl(input: DailyPnlInput): DailyPnlRow[] {
  const { store, dates, daysInMonth, orders, metaSpendByDate, shipments, walletTx, productCosts, settings, orderPriceByName } = input;
  const calcOrderCosts = makeOrderCostCalc(store, productCosts);
  const rental = getRentalCosts(store, settings);
  const adExtras = getAdvertisingExtras(store, settings);
  const aiModels = getAIModelCosts(store, settings);

  // Passbook buckets: RTO shipping and cancel refunds by event date, forward
  // shipping by Shipmozo orderId.
  const rtoShippingByDate: Record<string, number> = {};
  const cancelRefundByDate: Record<string, number> = {};
  const fwdByOrderId: Record<string, number> = {};
  for (const t of walletTx) {
    const amt = Math.abs(t.amount);
    if (t.category === "FORWARD_SHIPPING") {
      if (t.orderId) fwdByOrderId[t.orderId] = (fwdByOrderId[t.orderId] ?? 0) + amt;
    } else if (t.category === "RTO_SHIPPING") {
      const d = toISTDate(t.txnDate);
      rtoShippingByDate[d] = (rtoShippingByDate[d] ?? 0) + amt;
    } else if (t.category === "CANCEL_REFUND") {
      const d = toISTDate(t.txnDate);
      cancelRefundByDate[d] = (cancelRefundByDate[d] ?? 0) + amt;
    }
  }

  // Actual forward-shipping cost per Shopify order name (falls back to the
  // configured per-SKU estimate when no wallet row matched yet).
  const shippingByOrderName: Record<string, number> = {};
  const shopifyNameByTrackingId = new Map<string, string>();
  const rtoStatusOrderNames = new Set<string>();
  for (const s of shipments) {
    if (s.shopifyOrderName && s.trackingId) {
      shopifyNameByTrackingId.set(s.trackingId, s.shopifyOrderName);
      if (fwdByOrderId[s.trackingId] !== undefined) shippingByOrderName[s.shopifyOrderName] = fwdByOrderId[s.trackingId];
    }
    if (s.status === "rto" && s.shopifyOrderName) rtoStatusOrderNames.add(s.shopifyOrderName);
  }

  const rtoCountByDate: Record<string, number> = {};
  const rtoValueByDate: Record<string, number> = {};
  for (const { trackingId, eventDate } of rtoEventsFromPassbook(walletTx).events) {
    rtoCountByDate[eventDate] = (rtoCountByDate[eventDate] ?? 0) + 1;
    const name = shopifyNameByTrackingId.get(trackingId);
    const price = name ? orderPriceByName.get(name)?.totalPrice : undefined;
    rtoValueByDate[eventDate] = (rtoValueByDate[eventDate] ?? 0) + (price && price > 0 ? price : RTO_FALLBACK_SELLING_PRICE);
  }

  const ordersByDate: Record<string, ShopifyOrder[]> = {};
  for (const o of orders) {
    if (o.financialStatus === "VOIDED") continue;
    (ordersByDate[toISTDate(o.createdAt)] ??= []).push(o);
  }

  const dayAdExtra = adExtras.goKwikEngage / daysInMonth;
  const dayRental = rental.total / daysInMonth;
  const dayAI = aiModels.total / daysInMonth;

  return dates.map((date) => {
    const dayOrders = ordersByDate[date] ?? [];
    const active = dayOrders.filter((o) => !rtoStatusOrderNames.has(o.name));
    const activeRevenue = active.reduce((s, o) => s + o.totalPrice, 0);
    const dayCOGS = active.reduce((s, o) => {
      const c = calcOrderCosts(o);
      const actualShipping = shippingByOrderName[o.name] ?? c.shipping;
      return s + c.productCost + c.transport + c.packaging + actualShipping + o.totalPrice * TXN_FEE_RATE;
    }, 0);
    const rtoCount = rtoCountByDate[date] ?? 0;
    const rtoShipping = rtoShippingByDate[date] ?? 0;
    const rtoPackaging = rtoCount * RTO_PACKAGING_COST;
    const cancelRefund = cancelRefundByDate[date] ?? 0;
    const adSpend = (metaSpendByDate[date] ?? 0) + dayAdExtra;
    // activeRevenue already leaves RTO'd orders out, so the RTO revenue
    // reversal is not subtracted again here; the RTO packaging recovered is
    // added back, as on the P&L statement.
    const profit = activeRevenue - dayCOGS - rtoShipping + rtoPackaging + cancelRefund - adSpend - dayRental - dayAI;
    return {
      date,
      sales: dayOrders.reduce((s, o) => s + o.totalPrice, 0),
      orders: dayOrders.length,
      activeOrders: active.length,
      activeRevenue,
      adSpend,
      varCosts: dayCOGS + rtoShipping - rtoPackaging - cancelRefund,
      profit,
      rtoCount,
      rtoValue: rtoValueByDate[date] ?? 0,
    };
  });
}
