import { NextRequest, NextResponse } from "next/server";
import { platformDb, audit } from "@/lib/platformDb";
import { verifyPassword } from "@/lib/zyvorAuth";
import { createPlatformToken, platformCookieOptions, PLATFORM_COOKIE } from "@/lib/platformAuth";
import { ensureBootstrapAdmin } from "@/lib/platformAdmin";
import { clientIp, recordHit, withinLimits, clearHits } from "@/lib/platformRateLimit";

const FAIL = { error: "Wrong email or password" };

export async function POST(req: NextRequest) {
  await ensureBootstrapAdmin();
  const body = await req.json().catch(() => ({}));
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password) return NextResponse.json({ error: "Enter your email and password" }, { status: 400 });

  const ipKey = `admin-login:ip:${clientIp(req.headers)}`;
  const emailKey = `admin-login:email:${email}`;
  if (!(await withinLimits([{ key: ipKey, max: 20, windowMs: 15 * 60 * 1000 }, { key: emailKey, max: 5, windowMs: 15 * 60 * 1000 }]))) {
    return NextResponse.json({ error: "Too many attempts. Try again in 15 minutes." }, { status: 429 });
  }

  const user = await platformDb.platformUser.findUnique({ where: { email } });
  const ok = !!user && user.status === "active" && !!user.passwordHash && (await verifyPassword(password, user.passwordHash));
  if (!ok) {
    await recordHit(ipKey, emailKey);
    if (user && !user.passwordHash) return NextResponse.json({ error: "No password set yet. Use “Set or reset password” below." }, { status: 401 });
    return NextResponse.json(FAIL, { status: 401 });
  }
  await clearHits(emailKey);
  await audit(`platform:${email}`, "platform.login", null);
  const res = NextResponse.json({ ok: true });
  res.cookies.set(PLATFORM_COOKIE, await createPlatformToken(user!.id), platformCookieOptions());
  return res;
}
