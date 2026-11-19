import { NextRequest, NextResponse } from "next/server";
import { STORE_COOKIE, isStoreId, requireStoreInfo } from "@/lib/stores";
import { loadStoreRegistry } from "@/lib/storeRegistry";
import { getActiveBrand } from "@/lib/activeStore";

export async function GET() {
  const brand = await getActiveBrand();
  return NextResponse.json({ store: requireStoreInfo(brand) });
}

export async function POST(req: NextRequest) {
  const { store } = await req.json().catch(() => ({}));
  await loadStoreRegistry();
  if (!isStoreId(store)) {
    return NextResponse.json({ error: "Invalid store" }, { status: 400 });
  }
  const res = NextResponse.json({ ok: true, store: requireStoreInfo(store) });
  // Not httpOnly: client components read it to theme the UI. It carries no secret.
  res.cookies.set(STORE_COOKIE, store, {
    httpOnly: false,
    secure: false,
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 30,
    path: "/",
  });
  return res;
}
