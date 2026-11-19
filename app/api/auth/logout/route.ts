import { NextRequest, NextResponse } from "next/server";
import { COOKIE_NAME, LEGACY_COOKIE_NAME, verifySessionToken } from "@/lib/auth";

export async function POST(req: NextRequest) {
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(COOKIE_NAME);
  // The old cookie name is also Towish's per-user session: delete it only
  // when it holds a shared-password token.
  const legacy = req.cookies.get(LEGACY_COOKIE_NAME)?.value;
  if (legacy && (await verifySessionToken(legacy))) res.cookies.delete(LEGACY_COOKIE_NAME);
  return res;
}
