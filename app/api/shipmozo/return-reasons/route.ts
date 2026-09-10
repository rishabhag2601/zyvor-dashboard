import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { smGet, smOk, isShipmozoConfigured } from "../client";

// List return reasons (id + title) for the Push-Return-Order API. Cached the
// same way warehouses/route.ts caches Get-Warehouses — live fetch, upsert, serve.
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (await isShipmozoConfigured(brand)) {
    try {
      // Live API returns `name`, despite the PDF documenting `title`.
      const resp = await smGet<{ id: number; name: string }[]>("/get-return-reason", brand);
      if (smOk(resp) && Array.isArray(resp.data)) {
        for (const r of resp.data) {
          await db.shipmozoReturnReason.upsert({
            where: { brand_shipmozoId: { brand, shipmozoId: r.id } },
            create: { brand, shipmozoId: r.id, title: r.name },
            update: { title: r.name },
          });
        }
      }
    } catch {
      // ignore — serve cache below
    }
  }
  const reasons = await db.shipmozoReturnReason.findMany({ where: { brand }, orderBy: { shipmozoId: "asc" } });
  return NextResponse.json({ reasons: reasons.map((r) => ({ id: r.shipmozoId, title: r.title })) });
}
