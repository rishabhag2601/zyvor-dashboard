import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import { randomInt, createHmac } from "node:crypto";
import { isStoreId, isLegacyStoreId } from "./stores";

// Per-user auth — fully separate cookie/secret from lib/auth.ts's
// shared-password session so the two can never be confused with (or
// piggyback off) one another. Since 2026-09-25 it serves two brands: Zyvor
// and Towish. Each has its own users (ZyvorUser table in that brand's DB), its
// own session cookie and its own signing secret, and a token carries its
// brand, so a Zyvor session can never open Towish or the other way round.
// Shukham stays on the old shared-password system. Since 2026-11 every store
// created by signup uses this system too (users in prisma/stores/<id>.db).
export type AuthBrand = string;
export const PER_USER_BRANDS: readonly AuthBrand[] = ["zyvor", "towish"];

// Zyvor or Towish: the two original per-user stores (own secrets, OTP login
// through Zyvor's mailbox).
export function isLegacyAuthBrand(v: unknown): v is "zyvor" | "towish" {
  return v === "zyvor" || v === "towish";
}

// Any per-user store. A signup store must be in the registry: server callers
// run loadStoreRegistry() (lib/storeRegistry.ts) first.
export function isAuthBrand(v: unknown): v is AuthBrand {
  return isLegacyAuthBrand(v) || (typeof v === "string" && !isLegacyStoreId(v) && isStoreId(v));
}

export const ZYVOR_COOKIE_NAME = "zyvor_session";
export function sessionCookieName(brand: AuthBrand): string {
  return `${brand}_session`;
}

const SESSION_TTL = "7d";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

function getSecret(brand: AuthBrand): Uint8Array {
  if (isLegacyAuthBrand(brand)) {
    const secret = brand === "towish" ? process.env.TOWISH_AUTH_SECRET : process.env.ZYVOR_AUTH_SECRET;
    return new TextEncoder().encode(secret ?? `dev-secret-change-me-${brand}`);
  }
  // Signup stores: one key per store, derived from PLATFORM_AUTH_SECRET, so a
  // token of one store never verifies for another. No dev fallback in
  // production.
  const root = process.env.PLATFORM_AUTH_SECRET;
  if (!root && process.env.NODE_ENV === "production") throw new Error("PLATFORM_AUTH_SECRET is not set");
  return new Uint8Array(createHmac("sha256", root ?? "dev-platform-secret-change-me").update(`store-session:${brand}`).digest());
}

export interface ZyvorSessionPayload {
  sub: number; // user id
  role: "admin" | "employee";
}

// Deliberately minimal: the session token only proves "who" and a coarse
// role, never the module list. Every protected request re-reads role/status/
// modules live from the DB (see middleware.ts + lib/zyvorAccess.ts) so an
// admin revoking access takes effect on the user's very next request, not
// just their next login.
export async function createZyvorSessionToken(userId: number, role: "admin" | "employee", brand: AuthBrand = "zyvor"): Promise<string> {
  return new SignJWT({ role, brand })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId))
    .setExpirationTime(SESSION_TTL)
    .sign(getSecret(brand));
}

export async function verifyZyvorSessionToken(token: string, brand: AuthBrand = "zyvor"): Promise<ZyvorSessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getSecret(brand));
    const sub = Number(payload.sub);
    if (!payload.sub || !Number.isInteger(sub) || (payload.role !== "admin" && payload.role !== "employee")) return null;
    // Tokens issued before 2026-09-25 carry no brand claim; they were all Zyvor's.
    if ((payload.brand ?? "zyvor") !== brand) return null;
    return { sub, role: payload.role };
  } catch {
    return null;
  }
}

export function zyvorSessionCookieOptions(): { httpOnly: true; secure: boolean; sameSite: "lax"; maxAge: number; path: string } {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: SESSION_MAX_AGE_SECONDS,
    path: "/",
  };
}

export async function hashPassword(password: string): Promise<string> {
  // BCRYPT_ROUNDS exists for the test suite only (tests/setupEnv.mjs).
  return bcrypt.hash(password, Number(process.env.BCRYPT_ROUNDS ?? 12));
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

// Module-access constants live in lib/zyvorModules.ts (pure, no bcrypt/jose)
// so client components can import them without pulling server-only crypto
// into the browser bundle. Re-exported here so existing server-side callers
// of lib/zyvorAuth don't need two import lines.
export type { ModuleKey } from "./zyvorModules";
export {
  ALL_MODULES,
  ADMIN_ONLY_MODULES,
  EMPLOYEE_ASSIGNABLE_MODULES,
  DEFAULT_EMPLOYEE_MODULES,
  defaultModulesForRole,
  parseModules,
  serializeModules,
} from "./zyvorModules";

// ── Login rate limiting ─────────────────────────────────────────────────
// In-memory sliding window, not a permanent account lockout: it never
// touches ZyvorUser.status, so it can't be used to brick an account, and it
// self-clears as failures age out of the window (a legitimate user who
// mistypes a few times just waits, they're never locked out until an admin
// intervenes). Resets on process restart, which is fine at this scale.
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
const failureLog = new Map<string, number[]>();

// scope keeps password-login failures, OTP-verify failures, and OTP-send
// cooldowns in separate namespaces sharing the same sliding-window map, so a
// user hammering OTP requests can't also trip (or be tripped by) the
// password-login limiter for the same email.
function rateLimitKey(scope: string, ip: string, email: string): string {
  return `${scope}:${ip}:${email.toLowerCase()}`;
}

export function isRateLimited(ip: string, email: string, scope = "pwd"): boolean {
  const key = rateLimitKey(scope, ip, email);
  const now = Date.now();
  const attempts = (failureLog.get(key) ?? []).filter((t) => now - t < FAILURE_WINDOW_MS);
  failureLog.set(key, attempts);
  return attempts.length >= MAX_FAILURES;
}

export function recordLoginFailure(ip: string, email: string, scope = "pwd"): void {
  const key = rateLimitKey(scope, ip, email);
  const now = Date.now();
  const attempts = (failureLog.get(key) ?? []).filter((t) => now - t < FAILURE_WINDOW_MS);
  attempts.push(now);
  failureLog.set(key, attempts);
}

export function clearLoginFailures(ip: string, email: string, scope = "pwd"): void {
  failureLog.delete(rateLimitKey(scope, ip, email));
}

// ── OTP send cooldown ────────────────────────────────────────────────────
// Separate from the failure-window limiter above: this isn't counting
// failures, it's a flat "don't send another code for N seconds" cooldown per
// email+IP, so a user can't spam their own inbox (or someone else's, if they
// don't own the email) with repeated code requests.
const OTP_SEND_COOLDOWN_MS = 60 * 1000;
const otpLastSent = new Map<string, number>();

export function isOtpSendOnCooldown(ip: string, email: string): boolean {
  const key = rateLimitKey("otp-send", ip, email);
  const last = otpLastSent.get(key);
  return last != null && Date.now() - last < OTP_SEND_COOLDOWN_MS;
}

export function markOtpSent(ip: string, email: string): void {
  otpLastSent.set(rateLimitKey("otp-send", ip, email), Date.now());
}

// ── OTP code generation/hashing ─────────────────────────────────────────
export const OTP_TTL_MS = 5 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;

export function generateOtpCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

// Same bcrypt primitive as passwords — a 6-digit code has far less entropy
// than a password, but the short TTL + attempt cap (checked in the verify
// route, not here) is what actually bounds guessability, not the hash choice.
export async function hashOtp(code: string): Promise<string> {
  return bcrypt.hash(code, 10);
}

export async function verifyOtp(code: string, hash: string): Promise<boolean> {
  return bcrypt.compare(code, hash);
}
