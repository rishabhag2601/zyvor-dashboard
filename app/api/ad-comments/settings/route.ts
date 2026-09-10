import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getAdCommentSettings, setAdCommentSettings } from "@/lib/adComments/settings";

export async function GET() {
  const brand = await getActiveBrand();
  return NextResponse.json(await getAdCommentSettings(brand));
}

export async function PUT(req: NextRequest) {
  const brand = await getActiveBrand();
  const body = await req.json().catch(() => ({}));
  const values: { autoReplyGood?: boolean; autoHideSpam?: boolean } = {};
  if (typeof body.autoReplyGood === "boolean") values.autoReplyGood = body.autoReplyGood;
  if (typeof body.autoHideSpam === "boolean") values.autoHideSpam = body.autoHideSpam;
  return NextResponse.json(await setAdCommentSettings(brand, values));
}
