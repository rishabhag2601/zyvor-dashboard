import { NextResponse } from "next/server";
import { sessionCookieName } from "@/lib/zyvorAuth";
import { currentAuthBrand } from "@/lib/zyvorSession";

// Signs out of the active brand's per-user session (Zyvor or Towish) only.
export async function POST() {
  const brand = await currentAuthBrand();
  const res = NextResponse.json({ ok: true, brand });
  res.cookies.delete(sessionCookieName(brand));
  return res;
}
