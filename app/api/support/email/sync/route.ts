import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { syncMailbox } from "@/lib/supportEmail/sync";
import { saveLastSync } from "@/lib/supportEmail/lastSync";

// "Sync now" button.
export async function POST() {
  const brand = await getActiveBrand();
  const r = await syncMailbox(brand);
  await saveLastSync(brand, r, "manual");
  return NextResponse.json(r, { status: r.ok ? 200 : 502 });
}
