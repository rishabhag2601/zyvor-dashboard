import { NextResponse } from "next/server";
import { ZYVOR_COOKIE_NAME } from "@/lib/zyvorAuth";

export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(ZYVOR_COOKIE_NAME);
  return res;
}
