import { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";
import { audit, platformDb } from "@/lib/platformDb";
import { markStepDone } from "@/lib/onboarding";

// Booking tool webhook (Cal.com or Calendly): a client booked or moved their
// onboarding call. Sets Store.onboardingCallAt and ticks book_call. Off
// unless BOOKING_WEBHOOK_SECRET is set (same secret configured in the tool).
// Excluded from the session middleware (matcher in middleware.ts).
//   Cal.com:  header X-Cal-Signature-256 = hex HMAC-SHA256(body)
//   Calendly: header Calendly-Webhook-Signature = "t=<ts>,v1=<hex HMAC-SHA256(ts + '.' + body)>"
function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function verify(req: NextRequest, body: string, secret: string): "cal" | "calendly" | null {
  const cal = req.headers.get("x-cal-signature-256");
  if (cal && safeEq(cal, createHmac("sha256", secret).update(body).digest("hex"))) return "cal";
  const cl = req.headers.get("calendly-webhook-signature");
  if (cl) {
    const parts = Object.fromEntries(cl.split(",").map((p) => p.split("=") as [string, string]));
    if (parts.t && parts.v1 && Math.abs(Date.now() / 1000 - Number(parts.t)) < 300 && safeEq(parts.v1, createHmac("sha256", secret).update(`${parts.t}.${body}`).digest("hex"))) return "calendly";
  }
  return null;
}

export async function POST(req: NextRequest) {
  const secret = process.env.BOOKING_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "Not configured" }, { status: 404 });
  const body = await req.text();
  const source = verify(req, body, secret);
  if (!source) return NextResponse.json({ error: "Bad signature" }, { status: 401 });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const json = JSON.parse(body) as any;
  let email: string | undefined;
  let start: string | undefined;
  let cancelled = false;
  let joinUrl: string | undefined;
  if (source === "cal") {
    email = json.payload?.attendees?.[0]?.email;
    start = json.payload?.startTime;
    joinUrl = json.payload?.metadata?.videoCallUrl ?? json.payload?.videoCallData?.url;
    cancelled = json.triggerEvent === "BOOKING_CANCELLED";
  } else {
    email = json.payload?.email;
    start = json.payload?.scheduled_event?.start_time;
    joinUrl = json.payload?.scheduled_event?.location?.join_url;
    cancelled = json.event === "invitee.canceled";
  }
  if (!email) return NextResponse.json({ ok: true, ignored: "no invitee email" });

  // The newest not-yet-live store with this contact email.
  const store = await platformDb.store.findFirst({
    where: { contactEmail: email.toLowerCase(), status: { in: ["SETUP", "PAUSED"] } },
    orderBy: { createdAt: "desc" },
  });
  if (!store) return NextResponse.json({ ok: true, ignored: "no matching store" });

  const at = cancelled || !start ? null : new Date(start);
  if (at && Number.isNaN(at.getTime())) return NextResponse.json({ error: "Bad start time" }, { status: 400 });
  await platformDb.store.update({ where: { id: store.id }, data: { onboardingCallAt: at, onboardingCallUrl: at && typeof joinUrl === "string" && /^https:\/\//.test(joinUrl) ? joinUrl : null } });
  await markStepDone(store.id, "book_call", "auto", !!at);
  await audit(`webhook:${source}`, cancelled ? "call.cancelled" : "call.booked", store.id, { at });
  return NextResponse.json({ ok: true, store: store.id });
}
