import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { createSessionToken, COOKIE_NAME } from "@/lib/auth";

const VALID_USER = process.env.DASHBOARD_USER ?? "towish";
// bcrypt hash of the login password; the plaintext is never stored.
const VALID_PASS_HASH = process.env.DASHBOARD_PASS_HASH ?? "";

export async function POST(req: NextRequest) {
  const { username, password } = await req.json();

  if (!VALID_PASS_HASH) {
    console.error("[auth] DASHBOARD_PASS_HASH is not set — login disabled");
    return NextResponse.json({ error: "Login is not configured" }, { status: 500 });
  }

  const passOk =
    typeof password === "string" && (await bcrypt.compare(password, VALID_PASS_HASH));
  if (username !== VALID_USER || !passOk) {
    return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
  }

  const token = await createSessionToken();
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: false,
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 7,
    path: "/",
  });
  return res;
}
