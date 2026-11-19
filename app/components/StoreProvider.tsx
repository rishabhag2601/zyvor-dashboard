"use client";
import { createContext, useContext } from "react";
import { addStore, type StoreInfo } from "@/lib/stores";

// Hands the current store's registry entry (from the platform DB, loaded in
// app/[store]/layout.tsx) to client components, so isStoreId() /
// getClientStore() / storeInfo() also know signup stores in the browser.
const StoreContext = createContext<StoreInfo | null>(null);

export function StoreProvider({ store, children }: { store: StoreInfo; children: React.ReactNode }) {
  // Browser only: on the server this module's registry is the real one,
  // kept by lib/storeRegistry.ts.
  if (typeof window !== "undefined") addStore(store);
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreInfo | null {
  return useContext(StoreContext);
}
