import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import {
  verifyOtp,
  OTP_MAX_ATTEMPTS,
  createZyvorSessionToken,
  zyvorSessionCookieOptions,
  sessionCookieName,
  isLegacyAuthBrand,
  isRateLimited,
  recordLoginFailure,
  clearLoginFailures,
} from "@/lib/zyvorAuth";

function clientIp(req: NextRequest): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return req.headers.get("x-real-ip") ?? "unknown";
}


export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const code = typeof body.code === "string" ? body.code.trim() : "";
  // OTP mail goes through Zyvor's own mailbox: Zyvor and Towish only.
  const brand = isLegacyAuthBrand(body.brand) ? body.brand : "zyvor";
  if (!email || !code) return NextResponse.json({ error: "Email and code are required" }, { status: 400 });

  const ip = clientIp(req);
  if (isRateLimited(ip, email, "otp-verify")) {
    return NextResponse.json({ error: "Too many attempts. Request a new code." }, { status: 429 });
  }

  const db = getDb(brand);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const user = await (db as any).zyvorUser.findUnique({ where: { email } });
  if (!user || user.status !== "active") {
    recordLoginFailure(ip, email, "otp-verify");
    return NextResponse.json({ error: "Invalid or expired code" }, { status: 401 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const otp = await (db as any).zyvorOtp.findFirst({ where: { userId: user.id }, orderBy: { createdAt: "desc" } });
  if (!otp) {
    recordLoginFailure(ip, email, "otp-verify");
    return NextResponse.json({ error: "Invalid or expired code" }, { status: 401 });
  }

  if (otp.expiresAt < new Date() || otp.attempts >= OTP_MAX_ATTEMPTS) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (db as any).zyvorOtp.delete({ where: { id: otp.id } });
    recordLoginFailure(ip, email, "otp-verify");
    return NextResponse.json({ error: "Invalid or expired code" }, { status: 401 });
  }

  const match = await verifyOtp(code, otp.codeHash);
  if (!match) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (db as any).zyvorOtp.update({ where: { id: otp.id }, data: { attempts: otp.attempts + 1 } });
    recordLoginFailure(ip, email, "otp-verify");
    return NextResponse.json({ error: "Invalid or expired code" }, { status: 401 });
  }

  // Success — consume the code (one-time use) and issue the same session
  // password login would, so both methods land on an identical authenticated
  // session.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (db as any).zyvorOtp.delete({ where: { id: otp.id } });
  clearLoginFailures(ip, email, "otp-verify");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (db as any).zyvorUser.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });

  const token = await createZyvorSessionToken(user.id, user.role as "admin" | "employee", brand);
  const res = NextResponse.json({ ok: true, role: user.role });
  res.cookies.set(sessionCookieName(brand), token, zyvorSessionCookieOptions());
  return res;
}
