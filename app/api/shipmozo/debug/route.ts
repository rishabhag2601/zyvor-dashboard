import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { smGet, isShipmozoConfigured } from "../client";

export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) return NextResponse.json({ error: "not_configured" });
  const id = req.nextUrl.searchParams.get("id") ?? "54797PD1464";
  const resp = await smGet(`/get-order-detail/${encodeURIComponent(id)}`, brand);
  return NextResponse.json({ raw: resp });
}
