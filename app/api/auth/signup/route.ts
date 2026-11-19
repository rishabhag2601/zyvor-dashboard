import { NextRequest, NextResponse } from "next/server";
import { provisionStore, validateSignup, SignupError } from "@/lib/provisioning";
import { createZyvorSessionToken, sessionCookieName, zyvorSessionCookieOptions } from "@/lib/zyvorAuth";
import { STORE_COOKIE } from "@/lib/stores";
import { clientIp, recordHit, withinLimits } from "@/lib/platformRateLimit";

// Self-serve signup. Public (under /api/auth, outside the middleware matcher).
// Creates the store in SETUP and logs the new admin straight in.
const HOUR = 60 * 60 * 1000;

async function turnstileOk(token: unknown, ip: string): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true; // captcha not configured
  if (typeof token !== "string" || !token) return false;
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({ secret, response: token, remoteip: ip }),
  });
  const body = (await res.json().catch(() => ({}))) as { success?: boolean };
  return body.success === true;
}

export async function POST(req: NextRequest) {
  const raw = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const ip = clientIp(req.headers);
  try {
    const input = validateSignup(raw);
    const ipKey = `signup:ip:${ip}`;
    const emailKey = `signup:email:${input.email}`;
    if (!(await withinLimits([{ key: ipKey, max: 5, windowMs: HOUR }, { key: emailKey, max: 3, windowMs: HOUR }]))) {
      return NextResponse.json({ error: "Too many signups from here. Try again in an hour." }, { status: 429 });
    }
    await recordHit(ipKey, emailKey);
    if (!(await turnstileOk(raw.captchaToken, ip))) {
      return NextResponse.json({ error: "Please complete the check and try again." }, { status: 400 });
    }

    const result = await provisionStore(input, req.headers);
    const res = NextResponse.json({ ok: true, store: result.storeId, redirect: `/${result.storeId}`, mails: result.mails });
    const token = await createZyvorSessionToken(result.userId, "admin", result.storeId);
    res.cookies.set(sessionCookieName(result.storeId), token, zyvorSessionCookieOptions());
    res.cookies.set(STORE_COOKIE, result.storeId, { httpOnly: false, secure: false, sameSite: "lax", maxAge: 60 * 60 * 24 * 30, path: "/" });
    return res;
  } catch (err) {
    if (err instanceof SignupError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(`[signup] failed: ${(err as Error).stack ?? err}`);
    return NextResponse.json({ error: "Signup failed on our side. Nothing was created; please try again." }, { status: 500 });
  }
}
