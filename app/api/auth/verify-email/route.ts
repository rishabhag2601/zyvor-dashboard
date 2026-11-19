import { NextRequest, NextResponse } from "next/server";
import { consumeToken } from "@/lib/authTokens";
import { audit, platformDb } from "@/lib/platformDb";
import { markStepDone } from "@/lib/onboarding";

// Link target from the verification mail. Marks the store's contact email
// verified (and the verify_email onboarding step done).
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const row = await consumeToken("verify_email", typeof body.token === "string" ? body.token : "");
  if (!row || !row.storeId) return NextResponse.json({ error: "This link is invalid or has expired." }, { status: 400 });
  const store = await platformDb.store.findUnique({ where: { id: row.storeId } });
  if (!store || store.contactEmail !== row.email) return NextResponse.json({ error: "This link is invalid or has expired." }, { status: 400 });
  if (!store.emailVerifiedAt) {
    await platformDb.store.update({ where: { id: store.id }, data: { emailVerifiedAt: new Date() } });
    await markStepDone(store.id, "verify_email", "auto");
    await audit(`client:${row.email}`, "email.verified", store.id);
  }
  return NextResponse.json({ ok: true, store: store.id });
}
