// Display name of the courier aggregator a store ships through. UI labels
// only ("Sync Shipmozo", "Shipmozo Wallet Balance"…): API paths, env vars,
// DB columns and function names keep their own names. Every current store
// uses Shipmozo; a store that moves to another aggregator changes here.
import type { StoreId } from "./stores";

const PROVIDER_BY_STORE: Record<StoreId, string> = {
  zyvor: "Shipmozo",
  towish: "Shipmozo",
  shukham: "Shipmozo",
};

export function getCourierProviderName(store: string | null | undefined): string {
  return (store && PROVIDER_BY_STORE[store as StoreId]) || "Shipmozo";
}
