import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../client";
import { getWalletDetail } from "../wallet-detail";

// Small header-card summary: live wallet balance + total credit/debit
// (account lifetime, not range-scoped — webparex doesn't offer a ranged
// version of this endpoint, only the passbook rows do).
export async function GET() {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const result = await getWalletDetail();
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  return NextResponse.json(result.detail);
}
