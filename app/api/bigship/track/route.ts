import { NextRequest, NextResponse } from "next/server";
import { bsGet } from "../client";

export async function GET(req: NextRequest) {
  if (!process.env.BIGSHIP_USERNAME) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try {
    const data = await bsGet("/api/outbound/track-order", { CustomGlobalOrderId: id });
    return NextResponse.json(data);
  } catch (e: unknown) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
