import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { runAutoReplyPass } from "../../../ndr-auto-reply";

// Manual trigger (e.g. a "Run Auto-Reply Now" button) — normal session auth
// via middleware, same as every other /api/shipmozo/* route. The actual
// automatic run is scripts/ndr-auto-reply-cron.mjs hitting
// /api/internal/ndr-auto-reply-cron on a schedule; both paths share
// runAutoReplyPass so behavior never diverges.
export async function POST() {
  const brand = await getActiveBrand();
  const result = await runAutoReplyPass(brand);
  return NextResponse.json(result);
}
