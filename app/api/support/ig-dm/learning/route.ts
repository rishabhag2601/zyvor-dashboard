import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import {
  getSocialAutoIntents,
  getSocialStyleGuide,
  saveSocialStyleGuide,
  setSocialAutoIntents,
  socialReadiness,
  SOCIAL_READY_MIN_RATE,
  SOCIAL_READY_MIN_SAMPLES,
} from "@/lib/adComments/learning";

// Instagram DMs → Agent learning: how close each reply type is to going
// out unchanged, the per-type auto-reply switches, and the learned style guide.
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const [ready, guide, autoIntents, counts] = await Promise.all([
    socialReadiness(brand, "dm"),
    getSocialStyleGuide(brand, "dm"),
    getSocialAutoIntents(brand, "dm"),
    db.socialLesson.groupBy({ by: ["status"], where: { brand, channel: "dm" }, _count: { _all: true } }),
  ]);
  return NextResponse.json({
    readiness: ready,
    threshold: { samples: SOCIAL_READY_MIN_SAMPLES, rate: SOCIAL_READY_MIN_RATE },
    guide,
    autoIntents,
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
  });
}

// { autoIntents: string[] }  admins only: which reply types go out without a person
// { addRule: string }        owner rule (never changed by learning)
// { removeRule: id }         learned rules removed here are never learned again
export async function PATCH(req: NextRequest) {
  const brand = await getActiveBrand();
  const user = await getZyvorSessionUser();
  const body = await req.json().catch(() => ({}));
  if (Array.isArray(body.autoIntents)) {
    if (user?.role !== "admin") return NextResponse.json({ error: "only an admin can change auto-reply" }, { status: 403 });
    return NextResponse.json({ ok: true, autoIntents: await setSocialAutoIntents(brand, body.autoIntents, "dm") });
  }
  const g = await getSocialStyleGuide(brand, "dm");
  const now = new Date().toISOString();
  if (typeof body.addRule === "string" && body.addRule.trim()) {
    g.rules.push({ id: Math.random().toString(36).slice(2, 10), text: body.addRule.trim().slice(0, 300), count: 0, source: "owner", updatedAt: now });
  } else if (typeof body.removeRule === "string") {
    const r = g.rules.find((x) => x.id === body.removeRule);
    if (!r) return NextResponse.json({ error: "rule not found" }, { status: 404 });
    g.rules = g.rules.filter((x) => x.id !== r.id);
    if (r.source === "learned") g.removed = [...g.removed, r.text].slice(-100);
  } else return NextResponse.json({ error: "nothing to change" }, { status: 400 });
  await saveSocialStyleGuide(brand, g, "dm");
  return NextResponse.json({ ok: true, guide: g });
}
