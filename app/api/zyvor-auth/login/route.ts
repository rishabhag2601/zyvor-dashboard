import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import {
  verifyPassword,
  createZyvorSessionToken,
  zyvorSessionCookieOptions,
  sessionCookieName,
  isAuthBrand,
  isRateLimited,
  recordLoginFailure,
  clearLoginFailures,
} from "@/lib/zyvorAuth";
import { loadStoreRegistry } from "@/lib/storeRegistry";

function clientIp(req: NextRequest): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return req.headers.get("x-real-ip") ?? "unknown";
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  // Which brand's user system (Zyvor or Towish, 2026-09-25, or a signup
  // store); login page sends it.
  await loadStoreRegistry();
  const brand = isAuthBrand(body.brand) ? body.brand : "zyvor";

  if (!email || !password) {
    return NextResponse.json({ error: "Email and password are required" }, { status: 400 });
  }

  const ip = clientIp(req);
  if (isRateLimited(ip, email)) {
    return NextResponse.json({ error: "Too many failed attempts. Try again in a few minutes." }, { status: 429 });
  }

  const db = getDb(brand);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const user = await (db as any).zyvorUser.findUnique({ where: { email } });

  if (!user || user.status !== "active" || !user.passwordHash || !(await verifyPassword(password, user.passwordHash))) {
    recordLoginFailure(ip, email);
    // Same message either way — never reveal whether the email exists.
    return NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
  }

  clearLoginFailures(ip, email);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (db as any).zyvorUser.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });

  const token = await createZyvorSessionToken(user.id, user.role as "admin" | "employee", brand);
  const res = NextResponse.json({ ok: true, role: user.role });
  res.cookies.set(sessionCookieName(brand), token, zyvorSessionCookieOptions());
  return res;
}
