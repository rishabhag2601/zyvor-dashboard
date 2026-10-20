import { NextResponse } from "next/server";
import { mainDb as db } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";

// Non-secret numeric config (rent/personal/ad-extras/AI costs/targets) that
// Today and P&L need for their cost breakdowns — split out from
// /api/settings (which also returns live API credentials and must stay
// admin-only) so a pnl-only Zyvor employee isn't forced to choose between
// "P&L math breaks" and "employee can read Shopify/Meta/Shipmozo tokens".
// Keep this allowlist in sync with lib/costs.ts's getRentalCosts /
// getPersonalCosts / getAdvertisingExtras / getAIModelCosts / getTargets.
const SAFE_KEYS = new Set([
  "fixed_warehouse_rent", "fixed_gokwik", "fixed_personal_rent", "fixed_maid",
  "fixed_electricity", "fixed_food_other", "ad_gokwik_engage",
  "ai_claude", "ai_gemini", "ai_chatgpt", "ai_call_cost",
  "target_cpp", "target_roas", "bank_red_line", "daily_ad_budget",
]);

export async function GET() {
  const brand = await getActiveBrand();
  const settings = await db.setting.findMany();
  const obj: Record<string, string> = {};
  const prefix = `${brand}:`;

  if (brand === "towish") {
    for (const s of settings) {
      if (SAFE_KEYS.has(s.key)) obj[s.key] = s.value;
    }
  }
  for (const s of settings) {
    if (s.key.startsWith(prefix) && SAFE_KEYS.has(s.key.slice(prefix.length))) {
      obj[s.key.slice(prefix.length)] = s.value;
    }
  }
  return NextResponse.json(obj);
}
