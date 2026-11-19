import { NextRequest, NextResponse } from "next/server";
import { STORE_COOKIE } from "@/lib/stores";
import { createZyvorSessionToken, sessionCookieName, verifyPassword, zyvorSessionCookieOptions } from "@/lib/zyvorAuth";
import { findStoreUsers } from "@/lib/storeUsers";
import { getDb } from "@/lib/db";
import { clientIp, clearHits, recordHit, withinLimits } from "@/lib/platformRateLimit";

// Unified login (2026-11): one email + password for every per-user store.
// Finds the stores this email can log into, checks the password against
// each store's own user row, and sets that store's session cookie. One store:
// go there. Several: /select-store. Shukham's shared password is a separate
// form (/login?store=shukham → /api/auth/login).
const WINDOW = 15 * 60 * 1000;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password) return NextResponse.json({ error: "Email and password are required" }, { status: 400 });

  const ip = clientIp(req.headers);
  const ipKey = `login-fail:ip:${ip}`;
  const emailKey = `login-fail:email:${email}`;
  if (!(await withinLimits([{ key: ipKey, max: 20, windowMs: WINDOW }, { key: emailKey, max: 5, windowMs: WINDOW }]))) {
    return NextResponse.json({ error: "Too many failed attempts. Try again in a few minutes." }, { status: 429 });
  }

  const matches: { store: string; id: number; role: string }[] = [];
  for (const { store, user } of await findStoreUsers(email)) {
    if (user.passwordHash && (await verifyPassword(password, user.passwordHash))) {
      matches.push({ store, id: user.id, role: user.role });
    }
  }

  if (matches.length === 0) {
    await recordHit(ipKey, emailKey);
    // Same answer whether or not the email exists.
    return NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
  }
  await clearHits(emailKey);

  const wanted = typeof body.store === "string" ? body.store : null;
  const target = matches.length === 1 ? matches[0].store : matches.find((m) => m.store === wanted)?.store ?? null;
  const res = NextResponse.json({ ok: true, redirect: target ? `/${target}` : "/select-store" });
  for (const m of matches) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (getDb(m.store) as any).zyvorUser.update({ where: { id: m.id }, data: { lastLoginAt: new Date() } });
    const token = await createZyvorSessionToken(m.id, m.role as "admin" | "employee", m.store);
    res.cookies.set(sessionCookieName(m.store), token, zyvorSessionCookieOptions());
  }
  if (target) {
    res.cookies.set(STORE_COOKIE, target, { httpOnly: false, secure: false, sameSite: "lax", maxAge: 60 * 60 * 24 * 30, path: "/" });
  }
  return res;
}
