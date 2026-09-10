import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { ensureWaDefaults } from "@/lib/whatsapp/seed";
import { TEMPLATE_BY_KEY } from "@/lib/whatsapp/templates";
import { TRIGGERS, type Trigger } from "@/lib/whatsapp/types";

// List the per-store automation rules (one per trigger), joined with template
// titles for the UI. Seeds defaults on first access.
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  await ensureWaDefaults(brand);
  const rows = await db.waAutomation.findMany({ where: { brand } });
  const byTrigger = Object.fromEntries(rows.map((r) => [r.trigger, r]));
  const automations = TRIGGERS.map((t: Trigger) => {
    const r = byTrigger[t];
    const def = TEMPLATE_BY_KEY[t];
    return {
      trigger: t,
      title: def.title,
      category: def.category,
      templateKey: r?.templateKey ?? t,
      enabled: r?.enabled ?? false,
      delayMinutes: r?.delayMinutes ?? 0,
      config: JSON.parse(r?.config ?? "{}"),
    };
  });
  return NextResponse.json({ automations });
}

// Toggle / update a single automation rule.
export async function PUT(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const { trigger, enabled, delayMinutes, config } = await req.json();
  if (!TRIGGERS.includes(trigger)) {
    return NextResponse.json({ error: "unknown trigger" }, { status: 400 });
  }
  await db.waAutomation.upsert({
    where: { brand_trigger: { brand, trigger } },
    update: {
      ...(typeof enabled === "boolean" ? { enabled } : {}),
      ...(typeof delayMinutes === "number" ? { delayMinutes } : {}),
      ...(config !== undefined ? { config: JSON.stringify(config) } : {}),
    },
    create: { brand, trigger, templateKey: trigger, enabled: !!enabled, delayMinutes: delayMinutes ?? 0, config: config ? JSON.stringify(config) : "{}" },
  });
  return NextResponse.json({ ok: true });
}
