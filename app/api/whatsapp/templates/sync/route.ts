import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { syncTemplateStatuses } from "@/lib/whatsapp/metaTemplates";

// POST — pull real status/category/language/rejected_reason from Meta for
// every submitted template. Manual "Refresh status" button; also piggybacked
// hourly on scripts/inventory-alert-zyvor.mjs.
export async function POST() {
  const brand = await getActiveBrand();
  const result = await syncTemplateStatuses(brand);
  return NextResponse.json(result, { status: result.ok ? 200 : 502 });
}
