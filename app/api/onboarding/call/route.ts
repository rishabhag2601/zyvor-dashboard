import { NextRequest, NextResponse } from "next/server";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { listCallSlots, bookCall, CallBookingError } from "@/lib/onboardingCall";

// Onboarding call calendar (shared by all signup stores, lib/onboardingCall.ts).
// GET: the next 14 days of slots for this store. POST { start }: book or move
// this store's call (store admins only).
export async function GET() {
  const user = await getZyvorSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ days: await listCallSlots(user.brand) });
}

export async function POST(req: NextRequest) {
  const user = await getZyvorSessionUser();
  if (!user || user.role !== "admin") return NextResponse.json({ error: "Only a store admin can book the onboarding call" }, { status: 403 });
  const { start } = await req.json().catch(() => ({}));
  try {
    return NextResponse.json({ ok: true, ...(await bookCall(user.brand, String(start ?? ""), `client:${user.email}`, req.headers)) });
  } catch (err) {
    if (err instanceof CallBookingError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}
