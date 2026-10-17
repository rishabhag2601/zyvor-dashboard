import { NextRequest, NextResponse } from "next/server";
import { mainDb } from "@/lib/db";
import { getAutoCallRun, getAutoCallSettings, AUTO_COD_KEY, AUTO_NDR_KEY, AUTO_CALL_SLOTS, MAX_AUTO_CALLS, MAX_AUTO_DAYS } from "@/lib/voiceAgent/autoCalling";

// Scheduled auto-calling switches + last run, for the AI Calling page.
// Gated to the admin-only "ai-calling" module by lib/zyvorAccess.ts.
export async function GET() {
  return NextResponse.json({
    settings: await getAutoCallSettings(),
    run: getAutoCallRun(),
    slots: AUTO_CALL_SLOTS.map((s) => s.hour),
    maxCalls: MAX_AUTO_CALLS,
    maxDays: MAX_AUTO_DAYS,
  });
}

// PATCH {cod?: boolean, ndr?: boolean}
export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  for (const [field, key] of [["cod", AUTO_COD_KEY], ["ndr", AUTO_NDR_KEY]] as const) {
    if (typeof body[field] !== "boolean") continue;
    const value = String(body[field]);
    await mainDb.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
  }
  return NextResponse.json({ ok: true, settings: await getAutoCallSettings() });
}
