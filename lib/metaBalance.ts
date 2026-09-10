// Zyvor Meta ad account is prepaid — reads the remaining spendable balance
// for the low-balance WhatsApp alert. Confirmed live 2026-08-30 against
// act_27654168654168216: the flat `balance` field is NOT the number shown in
// Business Manager (returned 352049 = ₹3,520.49 while the account's actual
// spendable balance was ₹2,291.08) — `funding_source_details.display_string`
// ("Available balance (₹2,291.08 INR)") is the field that matches. Parse that
// string; fall back to balance/100 (logged) only if it's ever absent.
import { getMetaContext } from "./meta";

export interface MetaBalanceResult {
  ok: boolean;
  rupees?: number;
  source?: "display_string" | "balance_fallback";
  error?: string;
}

const DISPLAY_STRING_RE = /Available balance \(₹([\d,]+\.\d{2})/;

export async function fetchAvailableBalance(brand: string): Promise<MetaBalanceResult> {
  const ctx = await getMetaContext(brand);
  if (!ctx) return { ok: false, error: `Meta not configured for brand "${brand}"` };

  try {
    const params = new URLSearchParams({ fields: "balance,funding_source_details", access_token: ctx.token });
    const res = await fetch(`https://graph.facebook.com/v20.0/act_${ctx.accountId}?${params}`);
    const data = await res.json();
    if (data?.error) return { ok: false, error: data.error.message };

    const displayString: string | undefined = data?.funding_source_details?.display_string;
    const match = displayString ? DISPLAY_STRING_RE.exec(displayString) : null;
    if (match) {
      return { ok: true, rupees: parseFloat(match[1].replace(/,/g, "")), source: "display_string" };
    }

    if (data?.balance != null) {
      console.error(`[metaBalance] display_string missing/unparseable ("${displayString}") — falling back to balance/100`);
      return { ok: true, rupees: parseFloat(data.balance) / 100, source: "balance_fallback" };
    }

    return { ok: false, error: `no balance field in response: ${JSON.stringify(data).slice(0, 300)}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "network error" };
  }
}
