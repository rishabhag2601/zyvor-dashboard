import { cookies } from "next/headers";
import { getDb } from "./db";
import { verifyZyvorSessionToken, sessionCookieName, isAuthBrand, type AuthBrand } from "./zyvorAuth";
import { STORE_COOKIE } from "./stores";
import { loadStoreRegistry } from "./storeRegistry";

export interface ZyvorAuthedUser {
  id: number;
  email: string;
  role: string;
  status: string;
  modules: string;
  passwordHash: string;
  brand: AuthBrand; // which brand's user table this user came from
}

// Brand of the current request's per-user session: the active_store cookie
// (middleware keeps it in sync with the /{store} URL). Defaults to Zyvor.
export async function currentAuthBrand(): Promise<AuthBrand> {
  const v = (await cookies()).get(STORE_COOKIE)?.value;
  if (v && v !== "zyvor" && v !== "towish") await loadStoreRegistry(); // a signup store must be known
  return isAuthBrand(v) ? v : "zyvor";
}

export async function getZyvorSessionUser(brandArg?: AuthBrand): Promise<ZyvorAuthedUser | null> {
  const brand = brandArg ?? (await currentAuthBrand());
  const token = (await cookies()).get(sessionCookieName(brand))?.value;
  if (!token) return null;
  const session = await verifyZyvorSessionToken(token, brand);
  if (!session) return null;
  const db = getDb(brand);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const user = await (db as any).zyvorUser.findUnique({ where: { id: session.sub } });
  if (!user || user.status !== "active") return null;
  return { ...user, brand };
}
