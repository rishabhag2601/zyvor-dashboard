import { NextResponse } from "next/server";
import { bsGet } from "../client";

export async function GET() {
  if (!process.env.BIGSHIP_USERNAME) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  try {
    const data = await bsGet("/api/outbound/profile");
    return NextResponse.json(data);
  } catch (e: unknown) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
