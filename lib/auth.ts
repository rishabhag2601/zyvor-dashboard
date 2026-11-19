import { SignJWT, jwtVerify } from "jose";

const AUTH_SECRET = process.env.AUTH_SECRET ?? "dev-secret-change-me";
// Shukham's shared-password session. Was "towish_session" until 2026-11,
// the same name as Towish's per-user cookie, so logging into one store logged
// the browser out of the other. The old name is still accepted (and only if
// it verifies with AUTH_SECRET) until LEGACY_COOKIE_UNTIL; those tokens
// expire after 30 days anyway.
export const COOKIE_NAME = "shukham_session";
export const LEGACY_COOKIE_NAME = "towish_session";
export const LEGACY_COOKIE_UNTIL = Date.parse("2026-12-31T00:00:00Z");

function getSecret(): Uint8Array {
  return new TextEncoder().encode(AUTH_SECRET);
}

export async function createSessionToken(): Promise<string> {
  return new SignJWT({ authenticated: true })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("30d")
    .sign(getSecret());
}

export async function verifySessionToken(token: string): Promise<boolean> {
  try {
    await jwtVerify(token, getSecret());
    return true;
  } catch {
    return false;
  }
}
