import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { saveAdSetsForProduct } from "@/lib/diagnosis";

// Saves which Meta ad sets count as a product's ad spend on the Diagnosis
// page. Body { key, adSets: string[] }, or { key, adSets: null } to go back
// to the automatic name match.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const body = await req.json().catch(() => null);
  const key = typeof body?.key === "string" ? body.key : "";
  const adSets = body?.adSets === null ? null : Array.isArray(body?.adSets) ? body.adSets.filter((x: unknown) => typeof x === "string") : undefined;
  if (!key || adSets === undefined) return NextResponse.json({ error: "key and adSets (array or null) are required" }, { status: 400 });
  await saveAdSetsForProduct(brand, key, adSets);
  return NextResponse.json({ ok: true });
}
