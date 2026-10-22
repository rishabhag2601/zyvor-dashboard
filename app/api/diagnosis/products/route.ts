import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { listDiagnosisProducts } from "@/lib/diagnosis";

// Product picker for the Diagnosis page: every product that has orders.
export const dynamic = "force-dynamic";

export async function GET() {
  const brand = await getActiveBrand();
  try {
    return NextResponse.json({ products: await listDiagnosisProducts(brand) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
