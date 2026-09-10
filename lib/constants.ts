export type ProductType = "round_ottoman" | "cubical_pouf" | "chopping_board";

export interface ProductCost {
  product: number;
  transport: number;
  packaging: number;
  shipping: number;
  transactionFee: number;
}

export interface ProductPrice {
  prepaid: number;
  cod: number;
}

export const PRODUCT_COSTS: Record<ProductType, ProductCost> = {
  round_ottoman: { product: 576, transport: 50, packaging: 80, shipping: 545, transactionFee: 50 },
  cubical_pouf: { product: 940, transport: 50, packaging: 80, shipping: 545, transactionFee: 50 },
  chopping_board: { product: 375, transport: 30, packaging: 50, shipping: 150, transactionFee: 30 },
};

export const PRODUCT_PRICES: Record<ProductType, ProductPrice> = {
  round_ottoman: { prepaid: 2349, cod: 2499 },
  cubical_pouf: { prepaid: 2849, cod: 2999 },
  chopping_board: { prepaid: 999, cod: 1199 },
};

export const PACK_PRICES = {
  round_pack2_prepaid: 4748,
  round_pack2_cod: 4998,
};

export const FIXED_MONTHLY_COSTS = {
  warehouseRent: 14000,
  personalRent: 9000,
  maid: 1000,
  electricity: 1750,
  foodOther: 8500,
  goKwik: 4720,
};

export const TOTAL_FIXED_MONTHLY = Object.values(FIXED_MONTHLY_COSTS).reduce((a, b) => a + b, 0);

export const EXPENSE_CATEGORIES = [
  "Advertising",
  "Shipping & Logistics",
  "Packaging Materials",
  "Inventory / Products",
  "Warehouse Rent",
  "Personal Rent",
  "Utilities (Electricity)",
  "Food & Personal",
  "Staff / Maid",
  "Platform Fees (GoKwik)",
  "Software & Tools",
  "Travel & Transport",
  "Office Supplies",
  "Returns & Refunds",
  "Miscellaneous",
] as const;

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const PAYMENT_METHODS = [
  { value: "upi", label: "UPI" },
  { value: "bank_transfer", label: "Bank Transfer" },
  { value: "cash", label: "Cash" },
  { value: "credit_card", label: "Credit Card" },
] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number]["value"];

export const DEFAULT_TARGETS = {
  targetCPP: 450,
  targetROAS: 4.0,
  bankRedLine: 30000,
  dailyAdBudget: 2455,
};

export const META_ACCOUNTS: Record<string, string> = {
  towish:  "27780849824935008",
  shukham: "842674085327055",
};

// Legacy single-account ID (old Towish account — kept for reference)
export const META_ACCOUNT_ID_LEGACY = "1370908983627410";

export const GST_RATE = 0.18; // 18% — included in Shopify order totals & charged on Meta ad spend

// P&L revenue GST extraction rate, per brand — Zyvor and Shukham file under 3%
// (composition scheme), Towish stays at the standard 18% above.
export const PNL_GST_RATE_BY_BRAND: Record<string, number> = {
  zyvor: 0.03,
  shukham: 0.03,
};

// Flat re-packaging cost incurred per RTO order, part of the "RTO Packaging +
// Product Cost" P&L line alongside the RTO'd order's exact saved product cost.
export const RTO_PACKAGING_COST = 30;

// Approximate return shipping cost charged by the courier for RTO shipments
export const RTO_RETURN_SHIPPING_COST = 200;

// Fallback figures for RTO Deductions when a real value is genuinely
// unavailable — orders placed directly in Shimozo (Custom channel, no
// Shopify Order row behind them) or against a since-discontinued product
// (no ProductCost row and none will ever be set). Applied only inside the
// RTO Deductions calc, only when the real lookup comes back empty/₹0 — the
// affected orders still surface in the P&L warning banners so a genuinely
// missing cost on a still-active product stays visible instead of being
// silently absorbed by this default.
export const RTO_FALLBACK_SELLING_PRICE = 700;
export const RTO_FALLBACK_PRODUCT_COST = 90;

export const SHIPMENT_DELIVERED_STATUSES = ["delivered"];
export const SHIPMENT_RTO_STATUSES = ["rto", "return to origin", "rto initiated", "rto delivered", "rto in transit"];

// Shipmozo rate-calculator / push-order enums (from API docs).
export const SHIPMOZO_PACKAGE_TYPES = ["SPS", "MPS"] as const; // single / multi piece
export const SHIPMOZO_ROV_TYPES = ["ROV_OWNER", "ROV_CARRIER"] as const;
export const SHIPMOZO_SHIPMENT_TYPES = ["FORWARD", "RETURN"] as const;
export const SHIPMOZO_PAYMENT_TYPES = ["PREPAID", "COD"] as const;
