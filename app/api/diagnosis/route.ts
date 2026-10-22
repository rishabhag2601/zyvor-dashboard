import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { diagnoseProduct } from "@/lib/diagnosis";
import { todayIST } from "@/lib/format";

// Diagnosis of one product (lib/diagnosis.ts). Read-only. Gated by the
// "diagnosis" module in lib/zyvorAccess.ts.
export const dynamic = "force-dynamic";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const key = req.nextUrl.searchParams.get("key");
  const since = req.nextUrl.searchParams.get("since") || "2000-01-01";
  const until = req.nextUrl.searchParams.get("until") || todayIST();
  if (!key) return NextResponse.json({ error: "key is required" }, { status: 400 });
  if (!DATE.test(since) || !DATE.test(until) || since > until) return NextResponse.json({ error: "since/until must be YYYY-MM-DD, since on or before until" }, { status: 400 });
  try {
    const d = await diagnoseProduct(brand, key, since, until);
    if (!d) return NextResponse.json({ error: "Product not found" }, { status: 404 });
    return NextResponse.json(d);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
