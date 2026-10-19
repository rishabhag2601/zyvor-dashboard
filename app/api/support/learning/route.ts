import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { getAutoIntents, getStyleGuide, readiness, READY_MIN_RATE, READY_MIN_SAMPLES, saveStyleGuide, setAutoIntents } from "@/lib/supportAgents/learning";

// Customer Support → Agent Learning: what the support agents learned from the
// team's replies, how close each kind of mail is to being sent unchanged, and
// the per-intent auto-send switches.
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const [ready, guide, auto, lessons, counts] = await Promise.all([
    readiness(brand),
    getStyleGuide(brand),
    getAutoIntents(brand),
    db.supportLesson.findMany({ where: { brand }, orderBy: { createdAt: "desc" }, take: 40 }),
    db.supportLesson.groupBy({ by: ["status"], where: { brand }, _count: { _all: true } }),
  ]);
  return NextResponse.json({
    readiness: ready,
    threshold: { samples: READY_MIN_SAMPLES, rate: READY_MIN_RATE },
    guide,
    autoIntents: auto,
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
    lessons: lessons.map((l) => ({
      id: l.id, emailId: l.emailId, intent: l.intent, kind: l.kind, changeLevel: l.changeLevel, similarity: l.similarity,
      status: l.status, error: l.error, lessons: JSON.parse(l.lessonsJson) as string[], aiDraft: l.aiDraft, finalReply: l.finalReply,
      customerText: l.customerText.slice(0, 500), sentBy: l.sentBy, createdAt: l.createdAt,
    })),
  });
}

// { autoIntents: string[] }            admins only: which kinds of mail go out without a person
// { addRule: string }                  owner rule (never changed by learning)
// { removeRule: id }                   learned rules removed here are never learned again
// { editRule: { id, text } }           becomes an owner rule
export async function PATCH(req: NextRequest) {
  const brand = await getActiveBrand();
  const user = await getZyvorSessionUser();
  const body = await req.json().catch(() => ({}));
  if (Array.isArray(body.autoIntents)) {
    if (user?.role !== "admin") return NextResponse.json({ error: "only an admin can change auto-send" }, { status: 403 });
    await setAutoIntents(brand, body.autoIntents);
    return NextResponse.json({ ok: true, autoIntents: await getAutoIntents(brand) });
  }
  const g = await getStyleGuide(brand);
  const now = new Date().toISOString();
  if (typeof body.addRule === "string" && body.addRule.trim()) {
    g.rules.push({ id: Math.random().toString(36).slice(2, 10), text: body.addRule.trim().slice(0, 300), count: 0, source: "owner", updatedAt: now });
  } else if (typeof body.removeRule === "string") {
    const r = g.rules.find((x) => x.id === body.removeRule);
    if (!r) return NextResponse.json({ error: "rule not found" }, { status: 404 });
    g.rules = g.rules.filter((x) => x.id !== r.id);
    if (r.source === "learned") g.removed = [...g.removed, r.text].slice(-100);
  } else if (body.editRule && typeof body.editRule.id === "string" && typeof body.editRule.text === "string" && body.editRule.text.trim()) {
    const r = g.rules.find((x) => x.id === body.editRule.id);
    if (!r) return NextResponse.json({ error: "rule not found" }, { status: 404 });
    Object.assign(r, { text: body.editRule.text.trim().slice(0, 300), source: "owner", updatedAt: now });
  } else return NextResponse.json({ error: "nothing to change" }, { status: 400 });
  await saveStyleGuide(brand, g);
  return NextResponse.json({ ok: true, guide: await getStyleGuide(brand) });
}
