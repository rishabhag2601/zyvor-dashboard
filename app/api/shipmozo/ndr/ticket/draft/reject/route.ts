import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../../../client";
import { rejectDraft } from "../../../../ai-ticket-draft";

// POST { draftId } — marks a draft REJECTED (feeds the approval-rate metric,
// does NOT create an approved example). Purely local — no webparex call.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const body = await req.json().catch(() => ({}));
  const draftId = Number(body?.draftId);
  if (!Number.isFinite(draftId)) return NextResponse.json({ ok: false, error: "draftId required" }, { status: 400 });
  await rejectDraft({ brand, draftId });
  return NextResponse.json({ ok: true });
}
