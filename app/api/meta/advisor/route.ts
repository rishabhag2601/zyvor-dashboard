import { NextRequest, NextResponse } from "next/server";
import { getOrRunAnalysis, type AdvisorAnalysis } from "@/lib/metaAdvisor";
import { getActiveBrand } from "@/lib/activeStore";
import fs from "fs";
import path from "path";

const LOG_DIR = path.join(process.cwd(), "logs", "meta-advisor");

// The advisor thread analyses the whole ad account set (all brands) so its
// memory stays coherent — but each store only sees its own ads in the response.
function scopeToBrand(analysis: AdvisorAnalysis, brand: string): AdvisorAnalysis {
  return { ...analysis, ads: analysis.ads.filter((a) => a.brand === brand) };
}

export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const date = req.nextUrl.searchParams.get("date") ?? undefined;
  const analysis = await getOrRunAnalysis(false, date);
  if (!analysis) {
    return NextResponse.json({ analysis: null, message: "No Meta ad data in DB for this date. Sync first." });
  }
  // Include whether a log file exists for this date
  const logExists = fs.existsSync(path.join(LOG_DIR, `${analysis.date}.txt`));
  return NextResponse.json({ analysis: scopeToBrand(analysis, brand), logExists });
}

export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const body = await req.json().catch(() => ({}));
  const force = body?.force === true;
  const date = body?.date as string | undefined;
  const analysis = await getOrRunAnalysis(force, date);
  if (!analysis) {
    return NextResponse.json(
      { error: "No Meta ad data in DB for this date. Sync from Meta first." },
      { status: 404 }
    );
  }
  return NextResponse.json({ analysis: scopeToBrand(analysis, brand) });
}
