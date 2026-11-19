import { NextRequest, NextResponse } from "next/server";
import { consumeToken } from "@/lib/authTokens";
import { findStoreUsers } from "@/lib/storeUsers";
import { getDb } from "@/lib/db";
import { hashPassword } from "@/lib/zyvorAuth";
import { audit } from "@/lib/platformDb";

// Sets the new password on every store login of the email (the same person
// across stores, e.g. the Zyvor admins who also run Towish).
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const password = typeof body.password === "string" ? body.password : "";
  if (password.length < 10) return NextResponse.json({ error: "Password must be at least 10 characters" }, { status: 400 });

  const row = await consumeToken("reset_password", typeof body.token === "string" ? body.token : "");
  if (!row) return NextResponse.json({ error: "This link is invalid or has expired. Ask for a new one." }, { status: 400 });

  const hash = await hashPassword(password);
  const users = await findStoreUsers(row.email);
  for (const { store, user } of users) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (getDb(store) as any).zyvorUser.update({ where: { id: user.id }, data: { passwordHash: hash } });
  }
  await audit(`client:${row.email}`, "password.reset", null, { stores: users.map((u) => u.store) });
  return NextResponse.json({ ok: true });
}
