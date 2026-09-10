// Live wallet balance/credit/debit summary — webparex panel endpoint, same
// auth as cod-balance.ts. Captured live 2026-08-15:
// GET /customer/wallet-detail?from=WEB ->
//   {"result":"1","message":"Success","data":[{"wallet_balance":19506.97,"total_credit":93466.62,"total_debit":73959.65}]}
import { getWebparexToken, webparexFetch, WEBPAREX_BASE } from "./webparex-client";

interface WalletDetailRaw {
  wallet_balance: number;
  total_credit: number;
  total_debit: number;
}

interface WalletDetailResponse {
  result: string;
  message: string;
  data: WalletDetailRaw[];
}

export interface WalletDetail {
  balance: number;
  totalCredit: number;
  totalDebit: number;
}

export async function getWalletDetail(): Promise<{ ok: true; detail: WalletDetail } | { ok: false; error: string }> {
  const token = await getWebparexToken();
  const resp = await webparexFetch<WalletDetailResponse>(`${WEBPAREX_BASE}/customer/wallet-detail?from=WEB`, { method: "GET" }, token);
  if (resp.result !== "1" || !resp.data?.[0]) {
    return { ok: false, error: resp.message ?? "wallet-detail failed" };
  }
  const row = resp.data[0];
  return {
    ok: true,
    detail: {
      balance: Number(row.wallet_balance) || 0,
      totalCredit: Number(row.total_credit) || 0,
      totalDebit: Number(row.total_debit) || 0,
    },
  };
}
