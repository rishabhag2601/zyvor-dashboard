// Courier aggregator a store ships through. Display name for UI labels only
// ("Sync Shipmozo", "Shipmozo Wallet Balance"…): API paths, env vars, DB
// columns and function names keep their own names. The provider id comes from
// the platform DB's Store.courierProvider (via the registry, see
// lib/storeRegistry.ts); the three legacy stores all use Shipmozo. Only the
// Shipmozo client exists today — every courier call goes through
// getCourierProvider() so a second aggregator can be added in one place.
import { storeInfo } from "./stores";

export type CourierProviderId = "shipmozo" | "shiprocket";

const PROVIDER_NAMES: Record<string, string> = {
  shipmozo: "Shipmozo",
  shiprocket: "Shiprocket",
};

// Aggregators that have a working client in this codebase.
export const SUPPORTED_COURIER_PROVIDERS: ReadonlySet<string> = new Set(["shipmozo"]);

export function getCourierProvider(store: string | null | undefined): string {
  return storeInfo(store)?.courierProvider ?? "shipmozo";
}

export function getCourierProviderName(store: string | null | undefined): string {
  const id = getCourierProvider(store);
  return PROVIDER_NAMES[id] ?? id;
}
