import { NextResponse } from "next/server";
import { fetchMetaAdSets, isMetaConfigured } from "@/lib/meta";
import { MOCK_ADSETS, MOCK_ADS } from "@/lib/data";
import { getActiveBrand } from "@/lib/activeStore";

export async function GET() {
  const brand = await getActiveBrand();
  if (!await isMetaConfigured(brand)) {
    return NextResponse.json({ source: "mock", adSets: MOCK_ADSETS, ads: MOCK_ADS });
  }

  const adSets = await fetchMetaAdSets(brand);
  if (!adSets) {
    return NextResponse.json({ source: "mock", adSets: MOCK_ADSETS, ads: MOCK_ADS });
  }

  return NextResponse.json({ source: "meta", adSets, ads: [] });
}
