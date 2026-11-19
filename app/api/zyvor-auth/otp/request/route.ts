import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { sendEmail } from "@/lib/email";
import {
  generateOtpCode,
  hashOtp,
  OTP_TTL_MS,
  isOtpSendOnCooldown,
  markOtpSent,
  isRateLimited,
  recordLoginFailure,
  isLegacyAuthBrand,
} from "@/lib/zyvorAuth";

function clientIp(req: NextRequest): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return req.headers.get("x-real-ip") ?? "unknown";
}

// Always the same response shape/message regardless of whether the email
// belongs to an active user — never reveal account existence. The only
// observable difference for an unknown/disabled email is that no email
// actually arrives, which is unavoidable without a real inbox. A fresh
// NextResponse must be built per call — a shared module-level instance's
// body stream drains after its first send and comes back empty on reuse.

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  // OTP mail goes through Zyvor's own mailbox: Zyvor and Towish only.
  const brand = isLegacyAuthBrand(body.brand) ? body.brand : "zyvor";
  const brandName = brand === "towish" ? "ToWish" : "Zyvor";
  if (!email) return NextResponse.json({ error: "Email is required" }, { status: 400 });

  const ip = clientIp(req);

  // Broad per-email/IP request-flood guard, separate from the 60s per-send
  // cooldown below — this catches someone cycling through many different
  // target emails from the same IP, not just repeated hits on one email.
  if (isRateLimited(ip, email, "otp-request-flood")) {
    return NextResponse.json({ error: "Too many requests. Try again later." }, { status: 429 });
  }
  recordLoginFailure(ip, email, "otp-request-flood");

  if (isOtpSendOnCooldown(ip, email)) {
    // Still generic — don't confirm the account exists just because we're
    // willing to say "slow down".
    return NextResponse.json({ ok: true, message: "If this is a valid account, a code was sent." });
  }

  const db = getDb(brand);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const user = await (db as any).zyvorUser.findUnique({ where: { email } });
  if (!user || user.status !== "active") {
    markOtpSent(ip, email); // still apply the cooldown, so probing many emails doesn't skip it
    return NextResponse.json({ ok: true, message: "If this is a valid account, a code was sent." });
  }

  const code = generateOtpCode();
  const codeHash = await hashOtp(code);
  const expiresAt = new Date(Date.now() + OTP_TTL_MS);

  // One active code per user — wipe any prior row before creating the new one.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (db as any).zyvorOtp.deleteMany({ where: { userId: user.id } });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (db as any).zyvorOtp.create({ data: { userId: user.id, codeHash, expiresAt } });

  markOtpSent(ip, email);

  const result = await sendEmail({
    to: email,
    subject: `Your ${brandName} Dashboard login code`,
    html: `<p>Your ${brandName} Dashboard login code is:</p><p style="font-size:28px;font-weight:700;letter-spacing:4px;">${code}</p><p>This code expires in 5 minutes. If you didn't request this, you can ignore this email.</p>`,
  });

  if (!result.ok) {
    // Sending failed after we already created the OTP row — log server-side
    // for diagnosis, but still return the generic response so we don't leak
    // whether the email exists via a different error path.
    console.error("[zyvor-otp] sendEmail failed:", result.error);
  }

  return NextResponse.json({ ok: true, message: "If this is a valid account, a code was sent." });
}
