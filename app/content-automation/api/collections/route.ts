import { NextRequest, NextResponse } from "next/server";
import { fetchCollections } from "@/lib/content-automation/shopify";
import type { Brand } from "@/lib/content-automation/claude";

export const runtime = "nodejs";

const BRANDS: Brand[] = ["towish", "shukham", "zyvor"];

export async function GET(req: NextRequest) {
  try {
    const brand = req.nextUrl.searchParams.get("brand") as Brand;
    if (!brand || !BRANDS.includes(brand)) {
      return NextResponse.json({ error: "Invalid brand." }, { status: 400 });
    }
    const collections = await fetchCollections(brand);
    return NextResponse.json({ collections });
  } catch (err) {
    console.error("[content-automation]", new Date().toISOString(), "collections:", (err as Error).message);
    return NextResponse.json({ collections: [], error: (err as Error).message }, { status: 200 });
  }
}
