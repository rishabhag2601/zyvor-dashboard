// Rate limits kept in the platform DB (RateHit), so they survive restarts and
// count across every route that shares a key. Used by signup, login and
// password reset. lib/zyvorAuth.ts's in-memory limiter still guards the
// existing per-brand login and OTP routes.
import { platformDb } from "./platformDb";

export interface Limit {
  key: string; // e.g. "login:ip:1.2.3.4"
  max: number;
  windowMs: number;
}

// True when every limit still has room. Does not record anything.
export async function withinLimits(limits: Limit[]): Promise<boolean> {
  for (const l of limits) {
    const n = await platformDb.rateHit.count({ where: { key: l.key, at: { gt: new Date(Date.now() - l.windowMs) } } });
    if (n >= l.max) return false;
  }
  return true;
}

export async function recordHit(...keys: string[]): Promise<void> {
  await platformDb.rateHit.createMany({ data: keys.map((key) => ({ key })) });
  // Prune now and then; 1 day is longer than any window in use.
  if (Math.random() < 0.02) {
    await platformDb.rateHit.deleteMany({ where: { at: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) } } });
  }
}

export async function clearHits(key: string): Promise<void> {
  await platformDb.rateHit.deleteMany({ where: { key } });
}

export function clientIp(headers: Headers): string {
  const xff = headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return headers.get("x-real-ip") ?? "unknown";
}
