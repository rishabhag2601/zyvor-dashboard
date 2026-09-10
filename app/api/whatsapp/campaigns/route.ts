import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { ensureWaDefaults } from "@/lib/whatsapp/seed";
import { AUDIENCES, segmentCount, type Audience } from "@/lib/whatsapp/segments";
import { DEFAULT_TEMPLATES } from "@/lib/whatsapp/templates";

// List campaigns + audience sizes + the marketing templates usable as a
// broadcast body.
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  await ensureWaDefaults(brand);

  const campaigns = await db.waCampaign.findMany({ where: { brand }, orderBy: { id: "desc" } });
  const audiences = await Promise.all(
    AUDIENCES.map(async (a) => ({ ...a, count: await segmentCount(brand, a.key) }))
  );
  const templates = DEFAULT_TEMPLATES.filter((t) => t.category === "MARKETING").map((t) => ({
    key: t.key,
    variables: t.variables.filter((v) => v.name !== "customer_name"),
  }));

  return NextResponse.json({
    campaigns: campaigns.map((c) => ({
      id: c.id, name: c.name, templateKey: c.templateKey, status: c.status,
      totalCount: c.totalCount, sentCount: c.sentCount, failedCount: c.failedCount, createdAt: c.createdAt,
    })),
    audiences,
    templates,
  });
}

// Create a draft campaign.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const { name, templateKey, audience, vars } = await req.json();
  if (!name || !templateKey) return NextResponse.json({ error: "name & templateKey required" }, { status: 400 });
  const seg = { audience: (audience ?? "opted_in") as Audience, vars: vars ?? {} };
  const c = await db.waCampaign.create({
    data: { brand, name, templateKey, segment: JSON.stringify(seg), status: "draft" },
  });
  return NextResponse.json({ id: c.id });
}
