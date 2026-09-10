import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { syncAdComments } from "@/lib/adComments/sync";

// Manual "Sync now" — same function the cron calls. Always 200: ok:false +
// reason is expected, valid data (e.g. permission_pending), not a route error.
export async function POST() {
  const brand = await getActiveBrand();
  const result = await syncAdComments(brand);
  return NextResponse.json(result);
}
