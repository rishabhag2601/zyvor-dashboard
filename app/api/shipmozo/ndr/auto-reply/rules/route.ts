import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { getActiveReplyRules, NDR_REPLY_CATEGORIES } from "../../../ndr-auto-reply";

// Editable classification rules (label/description/replyText/active) behind
// the NDR auto-reply classifier — GET seeds the 6 default categories on
// first call (see SEED_RULES in ndr-auto-reply.ts) so the list is never
// empty; PUT lets the user tune wording/phrasing without a code change.
export async function GET() {
  const brand = await getActiveBrand();
  await getActiveReplyRules(brand); // ensures seed rows exist
  const db = getDb(brand);
  const rules = await db.ndrReplyRule.findMany({ where: { brand }, orderBy: { id: "asc" } });
  const settings = await db.ndrAutoReplySettings.upsert({ where: { brand }, create: { brand }, update: {} });
  return NextResponse.json({ ok: true, rules, autoReplyEnabled: settings.autoReplyEnabled });
}

export async function PUT(req: NextRequest) {
  const brand = await getActiveBrand();
  const body = await req.json().catch(() => ({}));
  const db = getDb(brand);

  if (typeof body?.autoReplyEnabled === "boolean") {
    await db.ndrAutoReplySettings.upsert({
      where: { brand },
      create: { brand, autoReplyEnabled: body.autoReplyEnabled },
      update: { autoReplyEnabled: body.autoReplyEnabled },
    });
  }

  const id = Number(body?.id);
  if (Number.isFinite(id) && id > 0) {
    const existing = await db.ndrReplyRule.findUnique({ where: { id } });
    if (!existing || existing.brand !== brand) return NextResponse.json({ ok: false, error: "rule not found" }, { status: 404 });

    const data: { description?: string; replyText?: string | null; active?: boolean; label?: string } = {};
    if (typeof body.description === "string") data.description = body.description;
    if (typeof body.label === "string") data.label = body.label;
    if (typeof body.active === "boolean") data.active = body.active;
    // replyText may be explicitly cleared (null) for CUSTOMER_CANCELLED only;
    // every other category keeps a non-empty template.
    if ("replyText" in body) {
      if (existing.category !== NDR_REPLY_CATEGORIES[0] && !body.replyText) {
        return NextResponse.json({ ok: false, error: "replyText required for this category" }, { status: 400 });
      }
      data.replyText = body.replyText || null;
    }
    const rule = await db.ndrReplyRule.update({ where: { id }, data });
    return NextResponse.json({ ok: true, rule });
  }

  return NextResponse.json({ ok: true });
}
