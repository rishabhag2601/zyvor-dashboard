import { NextResponse } from "next/server";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { platformDb } from "@/lib/platformDb";
import { sendVerificationMail } from "@/lib/onboarding";
import { recordHit, withinLimits } from "@/lib/platformRateLimit";
import { headers } from "next/headers";

// "Resend email" on the unverified banner. Outside the middleware matcher
// (/api/auth), so it checks the session itself.
export async function POST() {
  const user = await getZyvorSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const store = await platformDb.store.findUnique({ where: { id: user.brand } });
  if (!store || !store.contactEmail) return NextResponse.json({ error: "Nothing to verify" }, { status: 400 });
  if (store.emailVerifiedAt) return NextResponse.json({ ok: true, alreadyVerified: true });
  const key = `verify-resend:${store.id}`;
  if (!(await withinLimits([{ key, max: 5, windowMs: 60 * 60 * 1000 }]))) {
    return NextResponse.json({ error: "Too many emails. Try again in an hour." }, { status: 429 });
  }
  await recordHit(key);
  try {
    await sendVerificationMail(store.id, store.contactEmail, store.contactName ?? "there", await headers());
  } catch (err) {
    return NextResponse.json({ error: `Could not send the email: ${(err as Error).message}` }, { status: 502 });
  }
  return NextResponse.json({ ok: true });
}
