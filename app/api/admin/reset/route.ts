import { NextRequest, NextResponse } from "next/server";
import { platformDb, audit } from "@/lib/platformDb";
import { issueToken, consumeToken } from "@/lib/authTokens";
import { hashPassword } from "@/lib/zyvorAuth";
import { sendMail, appBaseUrl } from "@/lib/mailer";
import { resetPasswordMail } from "@/lib/mailTemplates";
import { ensureBootstrapAdmin } from "@/lib/platformAdmin";
import { clientIp, recordHit, withinLimits } from "@/lib/platformRateLimit";

const OK = { ok: true, message: "If this email is on the team, a link is on its way." };

// { email } sends a set-password link; { token, password } sets it.
export async function POST(req: NextRequest) {
  await ensureBootstrapAdmin();
  const body = await req.json().catch(() => ({}));

  if (typeof body.token === "string") {
    const password = typeof body.password === "string" ? body.password : "";
    if (password.length < 12) return NextResponse.json({ error: "Use at least 12 characters" }, { status: 400 });
    const row = await consumeToken("platform_reset", body.token);
    if (!row) return NextResponse.json({ error: "This link has expired or was already used. Ask for a new one." }, { status: 400 });
    const user = await platformDb.platformUser.findUnique({ where: { email: row.email } });
    if (!user || user.status !== "active") return NextResponse.json({ error: "This account is not active" }, { status: 403 });
    await platformDb.platformUser.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(password) } });
    await audit(`platform:${user.email}`, "platform.password_set", null);
    return NextResponse.json({ ok: true });
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: "Enter a valid email" }, { status: 400 });
  const ipKey = `admin-reset:ip:${clientIp(req.headers)}`;
  const emailKey = `admin-reset:email:${email}`;
  if (!(await withinLimits([{ key: ipKey, max: 10, windowMs: 60 * 60 * 1000 }, { key: emailKey, max: 3, windowMs: 60 * 60 * 1000 }]))) {
    return NextResponse.json({ error: "Too many requests. Try again later." }, { status: 429 });
  }
  await recordHit(ipKey, emailKey);
  const user = await platformDb.platformUser.findUnique({ where: { email } });
  if (!user || user.status !== "active") return NextResponse.json(OK);
  const token = await issueToken("platform_reset", email, null, 60 * 60 * 1000);
  try {
    await sendMail({ to: email, ...resetPasswordMail({ link: `${appBaseUrl(req.headers)}/admin/reset?token=${token}` }) });
  } catch (err) {
    console.error(`[admin-reset] mail failed: ${(err as Error).message}`);
    return NextResponse.json({ error: "Could not send the email. Try again later." }, { status: 502 });
  }
  return NextResponse.json(OK);
}
