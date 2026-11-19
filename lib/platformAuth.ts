// Sessions of platform users (platform admins and onboarding POCs) for the
// /admin console. Own cookie and own key (derived from PLATFORM_AUTH_SECRET),
// so a platform session never opens a store and a store session never opens
// /admin. Every request re-reads the user from the platform DB.
import { SignJWT, jwtVerify } from "jose";
import { createHmac } from "node:crypto";
import { cookies } from "next/headers";
import { platformDb } from "./platformDb";

export const PLATFORM_COOKIE = "platform_session";
const TTL_SECONDS = 60 * 60 * 12;

export type PlatformRole = "platform_admin" | "poc";

function key(): Uint8Array {
  const root = process.env.PLATFORM_AUTH_SECRET;
  if (!root && process.env.NODE_ENV === "production") throw new Error("PLATFORM_AUTH_SECRET is not set");
  return new Uint8Array(createHmac("sha256", root ?? "dev-platform-secret-change-me").update("platform-session").digest());
}

export async function createPlatformToken(userId: number): Promise<string> {
  return new SignJWT({ kind: "platform" }).setProtectedHeader({ alg: "HS256" }).setSubject(String(userId)).setExpirationTime(`${TTL_SECONDS}s`).sign(key());
}

export async function verifyPlatformToken(token: string | undefined): Promise<number | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key());
    const id = Number(payload.sub);
    return payload.kind === "platform" && Number.isInteger(id) ? id : null;
  } catch {
    return null;
  }
}

export function platformCookieOptions() {
  return { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, maxAge: TTL_SECONDS, path: "/" };
}

export interface PlatformSessionUser {
  id: number;
  email: string;
  name: string;
  role: PlatformRole;
}

export async function getPlatformUser(): Promise<PlatformSessionUser | null> {
  const id = await verifyPlatformToken((await cookies()).get(PLATFORM_COOKIE)?.value);
  if (!id) return null;
  const u = await platformDb.platformUser.findUnique({ where: { id } });
  if (!u || u.status !== "active") return null;
  return { id: u.id, email: u.email, name: u.name, role: u.role as PlatformRole };
}

// A POC only sees and changes the stores assigned to them.
export async function canSeeStore(user: PlatformSessionUser, storeId: string): Promise<boolean> {
  if (user.role === "platform_admin") return true;
  const s = await platformDb.store.findUnique({ where: { id: storeId }, select: { pocId: true } });
  return s?.pocId === user.id;
}
