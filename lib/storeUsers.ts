// Store logins across stores, for the unified /login and password reset.
// Zyvor and Towish users are read from their DBs directly; signup stores are
// found through StoreUserIndex (platform DB).
import { getDb } from "./db";
import { platformDb } from "./platformDb";
import { loadStoreRegistry } from "./storeRegistry";
import { isStoreId } from "./stores";

export interface StoreUserRow {
  id: number;
  email: string;
  name: string | null;
  role: string;
  status: string;
  passwordHash: string | null;
}

const LEGACY_PER_USER = ["zyvor", "towish"] as const;

// Every store where this email has an active login, with the user row.
export async function findStoreUsers(email: string): Promise<{ store: string; user: StoreUserRow }[]> {
  await loadStoreRegistry();
  const indexed = await platformDb.storeUserIndex.findMany({ where: { email } });
  const stores = [...LEGACY_PER_USER, ...indexed.map((r) => r.storeId).filter((s) => isStoreId(s))];
  const out: { store: string; user: StoreUserRow }[] = [];
  for (const store of stores) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const user = (await (getDb(store) as any).zyvorUser.findUnique({ where: { email } })) as StoreUserRow | null;
    if (user && user.status === "active") out.push({ store, user });
  }
  return out;
}

// Keep StoreUserIndex in step with a signup store's users. No-op for Zyvor
// and Towish (not indexed).
export async function indexStoreUser(store: string, email: string): Promise<void> {
  if (store === "zyvor" || store === "towish" || store === "shukham") return;
  await platformDb.storeUserIndex.upsert({
    where: { email_storeId: { email, storeId: store } },
    create: { email, storeId: store },
    update: {},
  });
}

export async function unindexStoreUser(store: string, email: string): Promise<void> {
  if (store === "zyvor" || store === "towish" || store === "shukham") return;
  await platformDb.storeUserIndex.deleteMany({ where: { email, storeId: store } });
}
