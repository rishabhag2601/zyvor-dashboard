// Per-store cost engine (client-safe, no server imports).
// Product costs come from the ProductCost table (Settings → Product Costs);
// fixed costs and targets from per-store Settings. Towish falls back to the
// legacy hardcoded constants so historical P&L stays identical until edited.
import { PRODUCT_COSTS, FIXED_MONTHLY_COSTS, DEFAULT_TARGETS } from "./constants";
import type { StoreId } from "./stores";

export interface CostBreakdown {
  productCost: number;
  transport: number;
  packaging: number;
  shipping: number;
  transactionFee: number;
}

export interface ProductCostEntry {
  productId: string;
  title: string;
  product: number;
  transport: number;
  packaging: number;
  shipping: number;
  transactionFee: number;
  saved?: boolean;
}

interface OrderLike {
  totalPrice: number;
  lineItemCount: number;
  lineItems: { title: string; quantity: number; productId?: string; sku?: string }[];
}

export const ZERO_COSTS: CostBreakdown = { productCost: 0, transport: 0, packaging: 0, shipping: 0, transactionFee: 0 };

// Legacy Towish heuristic (pre product-cost table) — kept as fallback so
// Towish P&L doesn't change for products without a configured cost row.
function towishLegacyCosts(order: OrderLike): CostBreakdown {
  const isPack2 = order.lineItemCount >= 2;
  const firstTitle = order.lineItems[0]?.title?.toLowerCase() ?? "";
  const isCubical = !isPack2 && (firstTitle.includes("cubical") || firstTitle.includes("cube") || firstTitle.includes("pouf"));
  const type = isCubical ? "cubical_pouf" : "round_ottoman";
  const c = PRODUCT_COSTS[type];
  const units = isPack2 ? 2 : 1;
  return {
    productCost: c.product * units,
    transport: c.transport * units,
    packaging: c.packaging * units,
    shipping: c.shipping * units,
    transactionFee: c.transactionFee * units,
  };
}

/**
 * Returns an order→cost function for a store.
 * Line items are matched to configured product costs by Shopify productId first
 * (exact join — ProductCost is unique on [brand, productId]); title matching
 * (case-insensitive, exact then substring) is only a last-resort fallback for
 * line items with no productId (e.g. pre-fix synced orders). Unmatched items:
 * Towish uses the legacy heuristic for the whole order; other stores contribute
 * 0 until costs are configured — see findUnmatchedProductCosts for surfacing
 * those instead of letting them stay silent.
 */
function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'");
}

// Title-match key: case, HTML entities, "&" vs "and", and stray whitespace
// are all cosmetic variation on the same product name, not a different
// product — pre-fix orders (no productId) synced with whichever spelling
// Shopify's title happened to have that day, and merchants edit "&"↔"and"
// on product pages without changing the productId. Collapsing all of these
// to one key is what makes title-fallback matching actually work for them.
function normalizeTitle(s: string): string {
  return decodeHtmlEntities(s)
    .toLowerCase()
    .replace(/\s*&\s*/g, " and ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Joins a line item to its ProductCost row: Shopify productId first (exact,
 * unique on [brand, productId]), title match only as a last-resort fallback
 * for line items synced before productId was tracked. Exported so callers
 * outside the COGS calc (e.g. RTO Product Cost Received) use the same fixed
 * join instead of re-implementing (or loosely re-approximating) it.
 */
export function makeLineMatcher(productCosts: ProductCostEntry[]) {
  const configured = productCosts.filter(
    (p) => p.saved !== false || p.product + p.transport + p.packaging + p.shipping + p.transactionFee > 0
  );
  const byProductId = new Map(configured.map((p) => [p.productId, p]));
  const byTitle = new Map(configured.map((p) => [normalizeTitle(p.title), p]));

  return (li: { title: string; productId?: string }): ProductCostEntry | null => {
    if (li.productId) {
      const exact = byProductId.get(li.productId);
      if (exact) return exact;
    }
    const t = normalizeTitle(li.title ?? "");
    const exactTitle = byTitle.get(t);
    if (exactTitle) return exactTitle;
    for (const [k, v] of byTitle) {
      if (t.includes(k) || k.includes(t)) return v;
    }
    return null;
  };
}

export function makeOrderCostCalc(
  brand: StoreId | string,
  productCosts: ProductCostEntry[]
): (order: OrderLike) => CostBreakdown {
  const findEntry = makeLineMatcher(productCosts);

  return (order: OrderLike): CostBreakdown => {
    let matchedAny = false;
    const sum: CostBreakdown = { ...ZERO_COSTS };
    for (const li of order.lineItems ?? []) {
      const entry = findEntry(li);
      if (!entry) continue;
      matchedAny = true;
      const q = li.quantity || 1;
      sum.productCost += entry.product * q;
      sum.transport += entry.transport * q;
      sum.packaging += entry.packaging * q;
      sum.shipping += entry.shipping * q;
      sum.transactionFee += entry.transactionFee * q;
    }
    if (matchedAny) return sum;
    return brand === "towish" ? towishLegacyCosts(order) : { ...ZERO_COSTS };
  };
}

export interface UnmatchedProductCost {
  title: string;
  productId?: string;
  orderCount: number;
  quantity: number;
  revenue: number; // order.totalPrice summed across affected orders — line-level pricing isn't stored, so this is order-level exposure, not a precise per-SKU figure
}

/**
 * Line items with no saved ProductCost row — the set that's currently
 * contributing a silent ₹0 to Product Cost. For the P&L warning banner.
 * Skips Towish (legacy heuristic covers unmatched items there, so ₹0 never
 * silently happens for that brand).
 */
export function findUnmatchedProductCosts(
  brand: StoreId | string,
  productCosts: ProductCostEntry[],
  orders: OrderLike[]
): UnmatchedProductCost[] {
  if (brand === "towish") return [];
  const findEntry = makeLineMatcher(productCosts);
  const byKey = new Map<string, UnmatchedProductCost>();

  for (const order of orders) {
    for (const li of order.lineItems ?? []) {
      if (findEntry(li)) continue;
      const key = li.productId ?? `title:${normalizeTitle(li.title ?? "")}`;
      const existing = byKey.get(key);
      if (existing) {
        existing.orderCount += 1;
        existing.quantity += li.quantity || 1;
        existing.revenue += order.totalPrice;
      } else {
        byKey.set(key, {
          title: li.title ?? "(untitled)",
          productId: li.productId,
          orderCount: 1,
          quantity: li.quantity || 1,
          revenue: order.totalPrice,
        });
      }
    }
  }
  return [...byKey.values()].sort((a, b) => b.revenue - a.revenue);
}

export interface FixedCosts {
  warehouseRent: number;
  personalRent: number;
  maid: number;
  electricity: number;
  foodOther: number;
  goKwik: number;
  total: number;
}

const num = (v: string | undefined, def: number) =>
  v !== undefined && v !== "" && !isNaN(Number(v)) ? Number(v) : def;

/** Fixed monthly costs from per-store settings. Towish defaults to the legacy constants; other stores default to 0. */
export function getFixedCosts(brand: StoreId | string, settings: Record<string, string>): FixedCosts {
  const legacy = brand === "towish";
  const d = (k: keyof typeof FIXED_MONTHLY_COSTS) => (legacy ? FIXED_MONTHLY_COSTS[k] : 0);
  const fc = {
    warehouseRent: num(settings.fixed_warehouse_rent, d("warehouseRent")),
    personalRent: num(settings.fixed_personal_rent, d("personalRent")),
    maid: num(settings.fixed_maid, d("maid")),
    electricity: num(settings.fixed_electricity, d("electricity")),
    foodOther: num(settings.fixed_food_other, d("foodOther")),
    goKwik: num(settings.fixed_gokwik, d("goKwik")),
  };
  return { ...fc, total: Object.values(fc).reduce((a, b) => a + b, 0) };
}

export interface RentalCosts {
  warehouseRent: number;
  platformFees: number;
  total: number;
}

export interface PersonalCosts {
  personalRent: number;
  maid: number;
  electricity: number;
  foodOther: number;
  total: number;
}

export interface AdvertisingExtras {
  goKwikEngage: number;
  total: number;
}

/** Rental module — warehouse rent + platform fees. Deducted in Net Profit. */
export function getRentalCosts(brand: StoreId | string, settings: Record<string, string>): RentalCosts {
  const legacy = brand === "towish";
  const rc = {
    warehouseRent: num(settings.fixed_warehouse_rent, legacy ? FIXED_MONTHLY_COSTS.warehouseRent : 0),
    platformFees: num(settings.fixed_gokwik, legacy ? FIXED_MONTHLY_COSTS.goKwik : 0),
  };
  return { ...rc, total: rc.warehouseRent + rc.platformFees };
}

/** Personal expenses — not company costs, shown for reference only, not deducted from Net Profit. */
export function getPersonalCosts(brand: StoreId | string, settings: Record<string, string>): PersonalCosts {
  const legacy = brand === "towish";
  const pc = {
    personalRent: num(settings.fixed_personal_rent, legacy ? FIXED_MONTHLY_COSTS.personalRent : 0),
    maid: num(settings.fixed_maid, legacy ? FIXED_MONTHLY_COSTS.maid : 0),
    electricity: num(settings.fixed_electricity, legacy ? FIXED_MONTHLY_COSTS.electricity : 0),
    foodOther: num(settings.fixed_food_other, legacy ? FIXED_MONTHLY_COSTS.foodOther : 0),
  };
  return { ...pc, total: Object.values(pc).reduce((a, b) => a + b, 0) };
}

/** Advertising line items beyond Meta spend (e.g. GoKwik-Engage), pro-rated daily. */
export function getAdvertisingExtras(brand: StoreId | string, settings: Record<string, string>): AdvertisingExtras {
  const legacy = brand === "towish";
  const goKwikEngage = num(settings.ad_gokwik_engage, legacy ? 5500 : 0);
  return { goKwikEngage, total: goKwikEngage };
}

export interface AIModelCosts {
  claude: number;
  gemini: number;
  chatgpt: number;
  total: number;
}

/** AI model subscription costs (Claude, Gemini, ChatGPT), pro-rated daily, deducted before Net Profit. */
export function getAIModelCosts(brand: StoreId | string, settings: Record<string, string>): AIModelCosts {
  const legacy = brand === "towish";
  const ac = {
    claude: num(settings.ai_claude, legacy ? 2000 : 0),
    gemini: num(settings.ai_gemini, legacy ? 2000 : 0),
    chatgpt: num(settings.ai_chatgpt, legacy ? 2000 : 0),
  };
  return { ...ac, total: ac.claude + ac.gemini + ac.chatgpt };
}

/** Default ₹ per answered AI call (OpenAI gpt-realtime-2 about ₹7.2 + Plivo about ₹0.3),
 *  measured from token usage in the voice-agent logs, 16-20 Oct 2026. */
export const DEFAULT_AI_CALL_COST = 7.5;

/** ₹ charged per answered (connected) AI call: COD confirmation + NDR. Not pro-rated. */
export function getAICallCost(settings: Record<string, string>): number {
  return num(settings.ai_call_cost, DEFAULT_AI_CALL_COST);
}

/** Targets from per-store settings (towish-agnostic defaults). */
export function getTargets(settings: Record<string, string>) {
  return {
    targetCPP: num(settings.target_cpp, DEFAULT_TARGETS.targetCPP),
    targetROAS: num(settings.target_roas, DEFAULT_TARGETS.targetROAS),
    bankRedLine: num(settings.bank_red_line, DEFAULT_TARGETS.bankRedLine),
    dailyAdBudget: num(settings.daily_ad_budget, DEFAULT_TARGETS.dailyAdBudget),
  };
}
