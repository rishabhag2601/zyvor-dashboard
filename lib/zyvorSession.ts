import { cookies } from "next/headers";
import { getDb } from "./db";
import { verifyZyvorSessionToken, ZYVOR_COOKIE_NAME } from "./zyvorAuth";

export interface ZyvorAuthedUser {
  id: number;
  email: string;
  role: string;
  status: string;
  modules: string;
  passwordHash: string;
}

// Server-only helper for API route handlers (always Node.js runtime,
// separate from middleware's own copy of this check) — re-verifies the
// session and re-reads the user live rather than trusting middleware alone.
export async function getZyvorSessionUser(): Promise<ZyvorAuthedUser | null> {
  const token = (await cookies()).get(ZYVOR_COOKIE_NAME)?.value;
  if (!token) return null;
  const session = await verifyZyvorSessionToken(token);
  if (!session) return null;
  const db = getDb("zyvor");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const user = await (db as any).zyvorUser.findUnique({ where: { id: session.sub } });
  if (!user || user.status !== "active") return null;
  return user;
}
