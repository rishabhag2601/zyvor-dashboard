import { NextRequest, NextResponse } from "next/server";
import { findStoreUsers } from "@/lib/storeUsers";
import { issueToken } from "@/lib/authTokens";
import { sendMail, appBaseUrl } from "@/lib/mailer";
import { resetPasswordMail } from "@/lib/mailTemplates";
import { clientIp, recordHit, withinLimits } from "@/lib/platformRateLimit";

// Always answers the same, whether or not the email has a login.
const OK = { ok: true, message: "If this email has an account, a reset link is on its way." };

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: "Enter a valid email" }, { status: 400 });

  const ipKey = `reset:ip:${clientIp(req.headers)}`;
  const emailKey = `reset:email:${email}`;
  if (!(await withinLimits([{ key: ipKey, max: 10, windowMs: 60 * 60 * 1000 }, { key: emailKey, max: 3, windowMs: 60 * 60 * 1000 }]))) {
    return NextResponse.json({ error: "Too many requests. Try again later." }, { status: 429 });
  }
  await recordHit(ipKey, emailKey);

  const users = await findStoreUsers(email);
  if (users.length === 0) return NextResponse.json(OK);

  const token = await issueToken("reset_password", email, null, 60 * 60 * 1000);
  try {
    await sendMail({ to: email, ...resetPasswordMail({ link: `${appBaseUrl(req.headers)}/reset-password?token=${token}` }) });
  } catch (err) {
    console.error(`[forgot-password] mail failed: ${(err as Error).message}`);
    return NextResponse.json({ error: "Could not send the email. Try again later." }, { status: 502 });
  }
  return NextResponse.json(OK);
}
