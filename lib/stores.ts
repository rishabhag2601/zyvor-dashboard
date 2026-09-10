// Store registry — the single source of truth for every store on the platform.
// Client-safe: no secrets, no node imports (middleware + client components import this).
// To onboard a new store: add an entry here, add its env vars
// ({ID}_SHOPIFY_STORE etc.), and run scripts/migrate-multistore-brand.mjs if needed.

export type StoreId = "towish" | "shukham" | "zyvor";

export const STORE_COOKIE = "active_store";

export interface StoreInfo {
  id: StoreId;
  name: string;
  domain: string;
  tagline: string;
  color: string;   // accent used across the UI
  initial: string; // logo letter — fallback when no logo image is set
  logo?: string;   // path under public/ to a real logo image, overrides initial when set
  hasMetaAds: boolean;
}

export const STORES: Record<StoreId, StoreInfo> = {
  towish: {
    id: "towish",
    name: "ToWish",
    domain: "towish.in",
    tagline: "Premium handcrafted home decor",
    color: "#6366f1",
    initial: "T",
    hasMetaAds: true,
  },
  shukham: {
    id: "shukham",
    name: "Shukham",
    domain: "shukham.com",
    tagline: "Spiritual & devotional products",
    color: "#10b981",
    initial: "S",
    hasMetaAds: true,
  },
  zyvor: {
    id: "zyvor",
    name: "Zyvor",
    domain: "zyvor.fashion",
    tagline: "Premium fashion jewelry",
    color: "#f59e0b",
    initial: "Z",
    logo: "/zyvor-logo-sm.png",
    hasMetaAds: false,
  },
};

export const STORE_IDS = Object.keys(STORES) as StoreId[];

export function isStoreId(v: unknown): v is StoreId {
  return typeof v === "string" && v in STORES;
}

// Read the active store from document.cookie (client components only).
export function getClientStore(): StoreId | null {
  if (typeof document === "undefined") return null;
  const m = document.cookie.match(new RegExp(`(?:^|;\\s*)${STORE_COOKIE}=([^;]+)`));
  const v = m?.[1];
  return isStoreId(v) ? v : null;
}
