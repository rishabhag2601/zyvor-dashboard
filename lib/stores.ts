// Store registry. Client-safe: no secrets, no node imports (middleware +
// client components import this).
//
// Since 2026-11 the registry lives in the platform DB (`Store` table,
// lib/storeRegistry.ts loads it server-side, StoreProvider hands it to client
// components). The three original stores below stay hard-coded as the
// fallback, so anything that imports STORES keeps working with no DB at all.
// New stores come from self-serve signup, never from editing this file.

// The three original stores. Code that is still bound to one of them by name
// (legacy credentials, Zyvor-only engines) compares against these literals.
export type LegacyStoreId = "towish" | "shukham" | "zyvor";
export const LEGACY_STORE_IDS: readonly LegacyStoreId[] = ["towish", "shukham", "zyvor"];
export function isLegacyStoreId(v: unknown): v is LegacyStoreId {
  return v === "towish" || v === "shukham" || v === "zyvor";
}

// Any store id: a legacy one or a signup store's slug.
export type StoreId = string;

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
  status?: StoreStatus; // from the platform DB; the static entries are LIVE
  courierProvider?: string;
  shopifyDomain?: string; // signup stores: the *.myshopify.com given when Shopify is connected
  platform?: string; // signup stores: website platform from signup (lib/platforms.ts)
}

export type StoreStatus = "NEW" | "SETUP" | "LIVE" | "PAUSED";

export const STORES: Record<LegacyStoreId, StoreInfo> = {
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

export const STORE_IDS = Object.keys(STORES) as LegacyStoreId[];

// Signup stores known to this JS context. Filled by registerStores(): on the
// server from the platform DB (lib/storeRegistry.ts), in the browser from the
// store layout (StoreProvider). Legacy stores are always known.
const registered = new Map<string, StoreInfo>();

export function registerStores(list: StoreInfo[]): void {
  registered.clear();
  for (const s of list) if (!isLegacyStoreId(s.id)) registered.set(s.id, s);
}

// Browser only: make one store (the current page's) known without dropping
// others. Called by StoreProvider.
export function addStore(info: StoreInfo): void {
  if (!isLegacyStoreId(info.id)) registered.set(info.id, info);
}

export function isStoreId(v: unknown): v is StoreId {
  return typeof v === "string" && (isLegacyStoreId(v) || registered.has(v));
}

// Display info for a known store, or null.
export function storeInfo(id: string | null | undefined): StoreInfo | null {
  if (!id) return null;
  if (isLegacyStoreId(id)) return STORES[id];
  return registered.get(id) ?? null;
}

// Every known store: the legacy ones first, then signup stores.
export function allStores(): StoreInfo[] {
  return [...STORE_IDS.map((id) => STORES[id]), ...registered.values()];
}

// Read the active store from document.cookie (client components only).
export function getClientStore(): StoreId | null {
  if (typeof document === "undefined") return null;
  const m = document.cookie.match(new RegExp(`(?:^|;\\s*)${STORE_COOKIE}=([^;]+)`));
  const v = m?.[1];
  return isStoreId(v) ? v : null;
}

// Display info for a store the caller has already validated (isStoreId /
// getActiveBrand). Throws for an unknown id rather than inventing a name.
export function requireStoreInfo(id: string): StoreInfo {
  const s = storeInfo(id);
  if (!s) throw new Error(`Unknown store "${id}"`);
  return s;
}
