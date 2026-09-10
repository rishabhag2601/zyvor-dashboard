// COD remittance balance — webparex panel endpoint, not the shipping-api.com
// batch list. The batch list only carries per-batch PENDING/PAID status; the
// account-level running balance (next remittance date/amount, total due)
// lives here and nowhere else. Captured live 2026-08-15:
// GET /customer/cod-remittance/balance?from=WEB ->
//   {"result":"1","message":"Success","data":[{"total":"96893","transferred":"96893","pending":"36949","next_cod":"27960","pay_date":"2026-08-18"}]}
import { getWebparexToken, webparexFetch, WEBPAREX_BASE } from "./webparex-client";

interface CodBalanceRaw {
  total: string;
  transferred: string;
  pending: string;
  next_cod: string;
  pay_date: string;
}

interface CodBalanceResponse {
  result: string;
  message: string;
  data: CodBalanceRaw[];
}

export interface CodBalance {
  totalGenerated: number;
  totalPaid: number;
  totalDue: number;
  nextRemittanceAmount: number;
  nextRemittanceDate: string;
}

export async function getCodBalance(): Promise<{ ok: true; balance: CodBalance } | { ok: false; error: string }> {
  const token = await getWebparexToken();
  const resp = await webparexFetch<CodBalanceResponse>(`${WEBPAREX_BASE}/customer/cod-remittance/balance?from=WEB`, { method: "GET" }, token);
  if (resp.result !== "1" || !resp.data?.[0]) {
    return { ok: false, error: resp.message ?? "cod-remittance/balance failed" };
  }
  const row = resp.data[0];
  return {
    ok: true,
    balance: {
      totalGenerated: parseFloat(row.total || "0"),
      totalPaid: parseFloat(row.transferred || "0"),
      totalDue: parseFloat(row.pending || "0"),
      nextRemittanceAmount: parseFloat(row.next_cod || "0"),
      nextRemittanceDate: row.pay_date,
    },
  };
}
