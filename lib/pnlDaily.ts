import { toISTDate } from "@/lib/format";
import { RTO_PACKAGING_COST, RTO_FALLBACK_SELLING_PRICE, RTO_FALLBACK_PRODUCT_COST } from "@/lib/constants";
import { makeOrderCostCalc, makeLineMatcher, getRentalCosts, getAdvertisingExtras, getAIModelCosts, getAICallCost, type ProductCostEntry } from "@/lib/costs";
import type { ShopifyOrder, SalesAnalytics } from "@/lib/shopify";

// Day-by-day P&L statement, shared by the P&L page (statement RTO lines,
// daily chart, daily table) and Analytics → Sales, Profit & RTO (2026-09-30).
// Each day uses the P&L statement's own formula, so any run of days adds up
// to the statement for that range. The formula lives here only.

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
  paymentType?: string | null; // PREPAID | COD
  partialPaid?: boolean; // COD with the PPCOD tag (lib/paymentType.ts)
}

const RTO_DEDUCTED_NARRATION = "order rto amount deducted";
// "Shimozo Wallet Deduction", the statement's only variable operating cost:
// exactly these 2 passbook narrations (case-insensitive, trimmed).
const SHIMOZO_WALLET_NARRATIONS = new Set(["order shipping amount deducted", RTO_DEDUCTED_NARRATION]);
const RTO_REFUND_NARRATION = "order rto amount refund";
export const TXN_FEE_RATE = 0.035; // 3.5% of order value (gross, inc-GST), charged per order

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


type OrderForRto = { totalPrice: number; lineItems: { title: string; quantity: number; productId?: string; sku?: string }[] };

// RTO lines of the P&L statement, by passbook event date: RTO count,
// packaging recovered, revenue reversal and product cost received, plus the
// orders that fell back to a flat estimate (shown on the P&L, never hidden).
//
// Join path: WalletTransaction.orderId (Shipmozo, e.g. "55063GR1030") →
// Shipment.trackingId → Shipment.shopifyOrderName → Order.name.
export function rtoByDateFromPassbook(
  walletTx: PnlWalletTx[],
  shipments: PnlShipment[],
  orderByName: Map<string, OrderForRto>,
  productCosts: ProductCostEntry[],
) {
  // Steps 1-2: passbook RTO events with duplicate dedupe and refund netting.
  const {
    events: rtoOrderIds, duplicateOrderCount, refundedOrderCount, droppedByNettingCount,
  } = rtoEventsFromPassbook(walletTx);

  // Step 3: Shipmozo orderId → Shopify order name, then → Order row.
  const shopifyNameByTrackingId = new Map(
    shipments.filter((s) => s.trackingId && s.shopifyOrderName).map((s) => [s.trackingId as string, s.shopifyOrderName as string])
  );

  const countByDate: Record<string, number> = {};
  const pkgByDate: Record<string, number> = {};
  const revByDate: Record<string, number> = {};
  const warnings: { shopifyOrderName: string; awb: string | null; reason: string }[] = [];
  // RTO Product Cost Received — same fixed productId-first join as the COGS
  // Product Cost line (makeLineMatcher); title-substring only as last
  // resort, never a loose default. Unresolved line items (no ProductCost
  // row, or a row with product=0) contribute ₹0 and surface in
  // rtoProductCostWarnings — never silently folded into the total.
  const findLineItemCost = makeLineMatcher(productCosts);
  const productCostByDate: Record<string, number> = {};
  const productCostMatchedByDate: Record<string, number> = {};
  const productCostUnmatchedByDate: Record<string, number> = {};
  const productCostWarnings: { shopifyOrderName: string; awb: string | null; reason: string }[] = [];

  for (const { trackingId, eventDate } of rtoOrderIds) {
    countByDate[eventDate] = (countByDate[eventDate] ?? 0) + 1;
    pkgByDate[eventDate] = (pkgByDate[eventDate] ?? 0) + RTO_PACKAGING_COST;

    const shopifyName = shopifyNameByTrackingId.get(trackingId);
    const order = shopifyName ? orderByName.get(shopifyName) : undefined;
    if (!order) {
      // No linked Order row at all — e.g. a Shimozo Custom-channel order
      // placed directly (never synced from Shopify). Still a real RTO,
      // just nothing to read a selling price or line items from, so both
      // figures fall back to the flat estimate instead of ₹0. Order still
      // surfaces in both warning lists so it stays visible, not hidden.
      warnings.push({ shopifyOrderName: shopifyName ?? trackingId, awb: null, reason: `no matching Order row — using fallback ₹${RTO_FALLBACK_SELLING_PRICE}` });
      productCostWarnings.push({ shopifyOrderName: shopifyName ?? trackingId, awb: null, reason: `no matching Order row — using fallback ₹${RTO_FALLBACK_PRODUCT_COST}` });
      revByDate[eventDate] = (revByDate[eventDate] ?? 0) + RTO_FALLBACK_SELLING_PRICE;
      productCostByDate[eventDate] = (productCostByDate[eventDate] ?? 0) + RTO_FALLBACK_PRODUCT_COST;
      productCostUnmatchedByDate[eventDate] = (productCostUnmatchedByDate[eventDate] ?? 0) + 1;
      continue;
    }
    if (!order.totalPrice || order.totalPrice <= 0) {
      warnings.push({ shopifyOrderName: shopifyName!, awb: null, reason: `Order.totalPrice is null/0 — using fallback ₹${RTO_FALLBACK_SELLING_PRICE}` });
      revByDate[eventDate] = (revByDate[eventDate] ?? 0) + RTO_FALLBACK_SELLING_PRICE;
    } else {
      revByDate[eventDate] = (revByDate[eventDate] ?? 0) + order.totalPrice;
    }

    let orderProductCost = 0;
    let unresolved = !order.lineItems || order.lineItems.length === 0;
    let reason = unresolved ? "order has no line items" : "";
    for (const li of order.lineItems ?? []) {
      const entry = findLineItemCost(li);
      const q = li.quantity || 1;
      if (!entry) { unresolved = true; reason = `no saved ProductCost for "${li.title}"`; continue; }
      if (entry.product <= 0) { unresolved = true; reason = `ProductCost.product is ₹0 for "${li.title}"`; continue; }
      orderProductCost += entry.product * q;
    }
    if (unresolved) {
      // Real cost lookup came back empty — commonly a since-discontinued
      // product with no ProductCost row left. Flat fallback instead of
      // ₹0/partial; order still listed below so a genuinely-missing cost
      // on a still-ACTIVE product stays visible and fixable in Settings.
      orderProductCost = RTO_FALLBACK_PRODUCT_COST;
      productCostWarnings.push({ shopifyOrderName: shopifyName!, awb: null, reason: `${reason} — using fallback ₹${RTO_FALLBACK_PRODUCT_COST}` });
      productCostUnmatchedByDate[eventDate] = (productCostUnmatchedByDate[eventDate] ?? 0) + 1;
    } else {
      productCostMatchedByDate[eventDate] = (productCostMatchedByDate[eventDate] ?? 0) + 1;
    }
    productCostByDate[eventDate] = (productCostByDate[eventDate] ?? 0) + orderProductCost;
  }
  return {
    rtoCountByDateMap: countByDate,
    rtoPackagingByDateMap: pkgByDate,
    rtoRevenueReversalByDateMap: revByDate,
    rtoRevenueReversalWarnings: warnings,
    rtoRefundedOrderCount: refundedOrderCount,
    rtoDroppedByNettingCount: droppedByNettingCount,
    rtoDuplicateOrderCount: duplicateOrderCount,
    rtoProductCostByDateMap: productCostByDate,
    rtoProductCostMatchedByDateMap: productCostMatchedByDate,
    rtoProductCostUnmatchedByDateMap: productCostUnmatchedByDate,
    rtoProductCostWarnings: productCostWarnings,
  };
}

export interface DailyPnlRow {
  date: string;
  hasMetaRow: boolean;    // the P&L counts fixed costs only on days with a Meta insights row
  netSales: number;       // Shopify net sales (ex-GST, after discounts and cancellations/returns); order value if Shopify was unreachable
  orders: number;         // non-cancelled orders placed that day
  activeOrders: number;   // ... excluding orders whose shipment is RTO
  cogs: number;           // product + transport + packaging of active orders placed that day
  walletDeduction: number;// Shimozo wallet shipping + RTO charges dated that day
  txnFees: number;        // 3.5% of active orders placed that day
  cancelRefund: number;   // passbook cancel refunds dated that day
  rtoCount: number;       // RTOs charged that day (passbook)
  rtoValue: number;       // RTO revenue reversal: order value of those RTOs
  rtoPackaging: number;   // packaging recovered from those RTOs
  rtoProductBack: number; // product cost received back from those RTOs
  adSpend: number;        // Meta spend + that day's share of fixed ad extras
  fixedCosts: number;     // that day's share of rental + AI model costs, plus that day's answered AI calls
  varCosts: number;       // everything between net sales and ads (see profit)
  profit: number;         // net profit / loss, as on the P&L statement
}

export interface DailyPnlInput {
  store: string;
  dates: string[];                          // IST YYYY-MM-DD, one row per date, in this order
  daysInMonth?: number;                     // spread monthly costs over this many days; default: each date's own month
  orders: ShopifyOrder[];                   // orders (any dates; only those placed on `dates` count)
  metaSpendByDate: Record<string, number>;  // a key present = the day has a Meta row
  salesByDate: Record<string, SalesAnalytics> | null; // Shopify daily sales; null = unreachable, fall back to order value
  shipments: PnlShipment[];
  walletTx: PnlWalletTx[];
  productCosts: ProductCostEntry[];
  settings: Record<string, string>;
  orderByName: Map<string, OrderForRto>;    // full order history, to price RTOs of older orders
  aiCallsByDate?: Record<string, number>;    // answered AI calls per day (/api/pnl/ai-calls), charged at getAICallCost()
}

export function dailyPnl(input: DailyPnlInput): DailyPnlRow[] {
  const { store, dates, orders, metaSpendByDate, salesByDate, shipments, walletTx, productCosts, settings, orderByName } = input;
  const calcOrderCosts = makeOrderCostCalc(store, productCosts);
  const rental = getRentalCosts(store, settings);
  const adExtras = getAdvertisingExtras(store, settings);
  const aiModels = getAIModelCosts(store, settings);
  const aiCallCost = getAICallCost(settings);

  const walletByDate: Record<string, number> = {};
  const cancelRefundByDate: Record<string, number> = {};
  for (const t of walletTx) {
    const d = toISTDate(t.txnDate);
    if (SHIMOZO_WALLET_NARRATIONS.has((t.narration || "").trim().toLowerCase())) walletByDate[d] = (walletByDate[d] ?? 0) - t.amount; // debits are negative
    else if (t.category === "CANCEL_REFUND") cancelRefundByDate[d] = (cancelRefundByDate[d] ?? 0) + Math.abs(t.amount);
  }

  const rtoStatusOrderNames = new Set(shipments.filter((s) => s.status === "rto" && s.shopifyOrderName).map((s) => s.shopifyOrderName as string));
  const rto = rtoByDateFromPassbook(walletTx, shipments, orderByName, productCosts);

  const wanted = new Set(dates);
  const ordersByDate: Record<string, ShopifyOrder[]> = {};
  for (const o of orders) {
    if (o.financialStatus === "VOIDED") continue;
    const d = toISTDate(o.createdAt);
    if (wanted.has(d)) (ordersByDate[d] ??= []).push(o);
  }

  return dates.map((date) => {
    const dayOrders = ordersByDate[date] ?? [];
    const active = dayOrders.filter((o) => !rtoStatusOrderNames.has(o.name));
    let cogs = 0, txnFees = 0, activeValue = 0;
    for (const o of active) {
      const c = calcOrderCosts(o);
      cogs += c.productCost + c.transport + c.packaging;
      txnFees += o.totalPrice * TXN_FEE_RATE;
      activeValue += o.totalPrice;
    }
    const netSales = salesByDate ? (salesByDate[date]?.netSales ?? 0) : activeValue;
    const walletDeduction = walletByDate[date] ?? 0;
    const cancelRefund = cancelRefundByDate[date] ?? 0;
    const rtoValue = rto.rtoRevenueReversalByDateMap[date] ?? 0;
    const rtoPackaging = rto.rtoPackagingByDateMap[date] ?? 0;
    const rtoProductBack = rto.rtoProductCostByDateMap[date] ?? 0;

    // Monthly costs are spread per day, and only over days that have a Meta
    // row, because the P&L statement counts its days that way.
    const hasMetaRow = date in metaSpendByDate;
    const [y, m] = date.split("-").map(Number);
    const dim = input.daysInMonth ?? new Date(y, m, 0).getDate();
    const adSpend = (metaSpendByDate[date] ?? 0) + (hasMetaRow ? adExtras.goKwikEngage / dim : 0);
    // AI calls are a real per-call charge, so they count on every day.
    const fixedCosts = (hasMetaRow ? (rental.total + aiModels.total) / dim : 0) + (input.aiCallsByDate?.[date] ?? 0) * aiCallCost;

    const varCosts = cogs + walletDeduction + txnFees - cancelRefund + rtoValue - rtoPackaging - rtoProductBack;
    return {
      date, hasMetaRow, netSales, orders: dayOrders.length, activeOrders: active.length,
      cogs, walletDeduction, txnFees, cancelRefund,
      rtoCount: rto.rtoCountByDateMap[date] ?? 0, rtoValue, rtoPackaging, rtoProductBack,
      adSpend, fixedCosts, varCosts,
      profit: netSales - varCosts - adSpend - fixedCosts,
    };
  });
}
