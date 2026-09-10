import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../../client";
import { getApprovalStats } from "../../../ai-ticket-draft";

// Quality signal for the eventual auto-reply graduation decision (Part 4 of
// the build spec) — approval rate over the last 30 days. Read-only.
export async function GET() {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const stats = await getApprovalStats(brand, 30);
  return NextResponse.json({ ok: true, stats });
}
