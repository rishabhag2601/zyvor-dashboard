import { NextRequest, NextResponse } from "next/server";
import { createSessionToken, COOKIE_NAME } from "@/lib/auth";

const VALID_USER = process.env.DASHBOARD_USER ?? "towish";
const VALID_PASS = process.env.DASHBOARD_PASS ?? "";

export async function POST(req: NextRequest) {
  const { username, password } = await req.json();

  if (username !== VALID_USER || password !== VALID_PASS) {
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
