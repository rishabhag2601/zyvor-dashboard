// Server-side store registry: reads the platform DB's `Store` table and keeps
// lib/stores.ts's in-memory registry (isStoreId / storeInfo / allStores) in
// step with it. Cached for REGISTRY_TTL_MS so middleware can call it on every
// request.
//
// The three legacy stores never depend on this: lib/stores.ts knows them
// statically, and seedLegacyStores() only adds their rows (status LIVE) so the
// admin console can list them. If the platform DB can't be read, the error is
// logged and only the legacy stores are known — a signup store then 404s and
// its guarded actions are refused (lib/storeStatus.ts fails closed), so a DB
// outage can never let a SETUP store act as LIVE.
import { platformDb } from "./platformDb";
import { STORES, STORE_IDS, registerStores, isLegacyStoreId, storeInfo, type StoreInfo, type StoreStatus } from "./stores";

const REGISTRY_TTL_MS = 30_000;

type StoreRow = Awaited<ReturnType<typeof platformDb.store.findMany>>[number];

let loadedAt = 0;
let loading: Promise<void> | null = null;
let rows = new Map<string, StoreRow>();
let seeded = false;

function toInfo(r: StoreRow): StoreInfo {
  const legacy = isLegacyStoreId(r.id) ? STORES[r.id] : null;
  return {
    id: r.id,
    name: r.name,
    domain: r.domain ?? r.shopifyDomain ?? "",
    tagline: r.tagline ?? legacy?.tagline ?? "",
    color: r.accentColor ?? legacy?.color ?? "#c4953f",
    initial: (r.name.trim()[0] ?? "?").toUpperCase(),
    logo: r.logoUrl ?? legacy?.logo,
    hasMetaAds: legacy?.hasMetaAds ?? true,
    status: r.status as StoreStatus,
    courierProvider: r.courierProvider,
    shopifyDomain: r.shopifyDomain ?? undefined,
    platform: legacy ? undefined : r.platform ?? undefined,
  };
}

// Adds the three original stores as LIVE rows if they are missing. Never
// changes an existing row (an admin may have edited it).
export async function seedLegacyStores(): Promise<void> {
  for (const id of STORE_IDS) {
    const s = STORES[id];
    const existing = await platformDb.store.findUnique({ where: { id } });
    if (existing) continue;
    await platformDb.store.create({
      data: {
        id,
        name: s.name,
        domain: s.domain,
        tagline: s.tagline,
        accentColor: s.color,
        logoUrl: s.logo ?? null,
        status: "LIVE",
        courierProvider: "shipmozo",
        legacy: true,
        liveAt: new Date(),
      },
    });
  }
}

async function load(): Promise<void> {
  try {
    if (!seeded) {
      await seedLegacyStores();
      seeded = true;
    }
    const list = await platformDb.store.findMany();
    rows = new Map(list.map((r) => [r.id, r]));
    registerStores(list.filter((r) => r.status !== "NEW").map(toInfo));
  } catch (err) {
    console.error(`[storeRegistry] platform DB unreadable, only the legacy stores are known: ${(err as Error).message}`);
    rows = new Map();
    registerStores([]);
  }
  loadedAt = Date.now();
}

export async function loadStoreRegistry(force = false): Promise<void> {
  if (!force && Date.now() - loadedAt < REGISTRY_TTL_MS) return;
  if (!loading) loading = load().finally(() => (loading = null));
  await loading;
}

// Drop the cache after a write (signup, status change, admin edit).
export async function refreshStoreRegistry(): Promise<void> {
  await loadStoreRegistry(true);
}

// Display info for a store, with its live status. NEW stores (signup not
// finished) are not returned.
export async function getStore(id: string): Promise<StoreInfo | null> {
  await loadStoreRegistry();
  return storeInfo(id) ? { ...storeInfo(id)!, ...(rows.get(id) ? toInfo(rows.get(id)!) : {}) } : null;
}

export async function listStores(): Promise<StoreInfo[]> {
  await loadStoreRegistry();
  const out: StoreInfo[] = STORE_IDS.map((id) => (rows.get(id) ? toInfo(rows.get(id)!) : { ...STORES[id], status: "LIVE" as const }));
  for (const r of rows.values()) if (!isLegacyStoreId(r.id) && r.status !== "NEW") out.push(toInfo(r));
  return out;
}

// Status for the go-live guard. The three legacy stores are always LIVE,
// with no DB read: their live calls, crons and courier bookings must never
// depend on the platform DB (the admin console doesn't offer Pause for them).
export async function getStoreStatus(id: string): Promise<StoreStatus | null> {
  if (isLegacyStoreId(id)) return "LIVE";
  await loadStoreRegistry();
  const r = rows.get(id);
  return r ? (r.status as StoreStatus) : null;
}

export async function getStoreRow(id: string): Promise<StoreRow | null> {
  await loadStoreRegistry();
  return rows.get(id) ?? null;
}
