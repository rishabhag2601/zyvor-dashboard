import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { smGet, smOk, isShipmozoConfigured } from "../client";
import { getCodBalance } from "../cod-balance";

interface RemittanceBatch {
  id: number;
  generated_date: string;
  generated_cod: string;
  ecod_charge: string;
  ecod_charge_gst: string;
  total_ecod_charge: string;
  wallet_used: string;
  net_payable_cod_amount: string;
  paid_cod: number;
  orders_count: number;
  payment_status: string;
  payment_date: string;
  bank_transaction_reference: string | null;
}

interface RemittanceResponse {
  result: string;
  message: string;
  total: number;
  total_pages: number;
  current_page: number;
  data: RemittanceBatch[];
}

export async function GET() {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const resp = await smGet<RemittanceBatch[]>("/get-cod-remittance", brand) as unknown as RemittanceResponse;
  if (!smOk(resp as never)) {
    return NextResponse.json({ error: resp.message ?? "get-cod-remittance failed" }, { status: 400 });
  }

  const balanceResult = await getCodBalance();

  return NextResponse.json({
    batches: resp.data ?? [],
    total: resp.total ?? 0,
    totalPages: resp.total_pages ?? 1,
    currentPage: resp.current_page ?? 1,
    balance: balanceResult.ok ? balanceResult.balance : null,
    balanceError: balanceResult.ok ? null : balanceResult.error,
  });
}
