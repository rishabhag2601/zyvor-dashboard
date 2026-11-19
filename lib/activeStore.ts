// Server-side helper: resolve the active store for the current request.
//
// No silent brand fallback — a missing/invalid active_store cookie throws
// instead of defaulting to any brand. A prior version defaulted to "towish"
// on the theory that "pages can never reach an API without the cookie
// because middleware forces /select-store first" — true for browser traffic,
// but that same default meant any cookie-less caller (a future script, a
// manual curl, a route hit directly) would silently read/write TOWISH data
// under a caller that may have intended a different brand. Audited every
// getActiveBrand() call site (~90 app/api/* routes) plus both live crons
// (scripts/sync-zyvor.mjs, scripts/meta-sync-zyvor.mjs — neither calls this;
// both hardcode their own brand directly) and both webhook routes (resolve
// brand independently, by shop-domain/phone-id, never via this cookie) —
// nothing legitimate depends on the default, so removing it has zero
// migration cost and closes the one real cross-brand collision path.
import { cookies } from "next/headers";
import { STORE_COOKIE, isStoreId, isLegacyStoreId, type StoreId } from "./stores";
import { loadStoreRegistry } from "./storeRegistry";

export class MissingBrandContextError extends Error {
  constructor() {
    super("No active brand context — the active_store cookie is missing or invalid. Refusing to guess a brand.");
    this.name = "MissingBrandContextError";
  }
}

export async function getActiveBrand(): Promise<StoreId> {
  const v = (await cookies()).get(STORE_COOKIE)?.value;
  if (isLegacyStoreId(v)) return v;
  // A signup store: must be in the platform DB's registry (not NEW).
  if (typeof v === "string" && v) {
    await loadStoreRegistry();
    if (isStoreId(v)) return v;
  }
  throw new MissingBrandContextError();
}
