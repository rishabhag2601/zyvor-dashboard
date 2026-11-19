import { revealSetting } from "./secretBox";
// Each brand's Meta ads can live under a different Business Manager (Zyvor's
// token has no access to Towish's ad account and vice versa) — resolve both
// the token and the ad account per brand instead of one shared global pair.
// Precedence: "{BRAND}_"-prefixed env var, then the brand-scoped Setting row
// ("{brand}:key", Towish keeps the legacy un-prefixed key) — mirrors
// app/api/settings/route.ts's LEGACY_TOWISH_KEYS convention.
async function resolveToken(brand: string): Promise<string | null> {
  const p = brand.toUpperCase();
  // "{BRAND}_ADS_TOKEN", not "{BRAND}_META_ACCESS_TOKEN" — matches the actual
  // .env.local convention (ZYVOR_ADS_TOKEN) and scripts/meta-sync-zyvor.mjs /
  // lib/adComments/graph.ts, which already resolve it this way. The old
  // "{BRAND}_META_ACCESS_TOKEN" name was never actually set for any brand.
  if (process.env[`${p}_ADS_TOKEN`]) return process.env[`${p}_ADS_TOKEN`]!;
  if (brand === "towish" && process.env.META_ACCESS_TOKEN) return process.env.META_ACCESS_TOKEN;
  try {
    const { mainDb: db } = await import("./db");
    const key = brand === "towish" ? "meta_access_token" : `${brand}:meta_access_token`;
    const row = await db.setting.findUnique({ where: { key } });
    return revealSetting(row?.value);
  } catch (err) {
    if (err instanceof Error && /authenticate|PLATFORM_ENCRYPTION_KEY/.test(err.message)) throw err; // sealed value, wrong key
    return null;
  }
}

async function resolveAccountId(brand: string): Promise<string | null> {
  const p = brand.toUpperCase();
  if (process.env[`${p}_META_AD_ACCOUNT_ID`]) return process.env[`${p}_META_AD_ACCOUNT_ID`]!;
  if (brand === "towish") return "1370908983627410"; // legacy default
  try {
    const { mainDb: db } = await import("./db");
    const row = await db.setting.findUnique({ where: { key: `${brand}:meta_ad_account_id` } });
    return row?.value ?? null;
  } catch {
    return null;
  }
}

export async function isMetaConfigured(brand = "towish"): Promise<boolean> {
  const [t, a] = await Promise.all([resolveToken(brand), resolveAccountId(brand)]);
  return !!t && !!a;
}

// Exposes the token+account pair other modules (Inventory's Meta balance
// alert) need for their own direct Graph API calls.
export async function getMetaContext(brand: string): Promise<{ token: string; accountId: string } | null> {
  const [token, accountId] = await Promise.all([resolveToken(brand), resolveAccountId(brand)]);
  if (!token || !accountId) return null;
  return { token, accountId };
}

export interface MetaDailyInsight {
  date: string;
  spend: number;
  impressions: number;
  reach?: number;
  clicks: number;
  ctr: number;
  purchases: number;
  roas: number;
}

export interface MetaAdSet {
  id: string;
  name: string;
  dailyBudget: number;
  spend: number;
  impressions: number;
  clicks: number;
  purchases: number;
  cpp: number;
  roas: number;
  status: string;
}

function parseInsightRows(data: Record<string, unknown>): MetaDailyInsight[] {
  return ((data?.data as Record<string, unknown>[]) ?? []).map((row) => {
    const actions = (row.actions as { action_type: string; value: string }[]) ?? [];
    const purchases = actions.find((a) => a.action_type === "purchase")?.value ?? "0";
    const actionValues = (row.action_values as { action_type: string; value: string }[]) ?? [];
    const purchaseValue = actionValues.find((a) => a.action_type === "purchase")?.value ?? "0";
    const spend = parseFloat(row.spend as string);
    return {
      date: row.date_start as string,
      spend,
      impressions: parseInt(row.impressions as string, 10),
      reach: parseInt((row.reach as string) ?? "0", 10) || 0,
      clicks: parseInt(row.clicks as string, 10),
      ctr: parseFloat(row.ctr as string),
      purchases: parseInt(purchases, 10),
      roas: spend > 0 ? parseFloat(purchaseValue) / spend : 0,
    };
  });
}

export async function fetchMetaInsights(brand = "towish", days = 30): Promise<MetaDailyInsight[] | null> {
  const since = new Date(Date.now() - days * 86400000).toISOString().split("T")[0];
  const until = new Date().toISOString().split("T")[0];
  return fetchMetaInsightsRange(brand, since, until);
}

export async function fetchMetaInsightsRange(brand: string, since: string, until: string): Promise<MetaDailyInsight[] | null> {
  const [META_TOKEN, META_ACCOUNT] = await Promise.all([resolveToken(brand), resolveAccountId(brand)]);
  if (!META_TOKEN || !META_ACCOUNT) return null;
  const params = new URLSearchParams({
    fields: "spend,impressions,reach,clicks,ctr,actions,action_values",
    time_range: JSON.stringify({ since, until }),
    time_increment: "1",
    access_token: META_TOKEN,
    limit: "365",
  });
  try {
    const res = await fetch(
      `https://graph.facebook.com/v20.0/act_${META_ACCOUNT}/insights?${params}`
    );
    const data = await res.json();
    if (data?.error) throw new Error(data.error.message);
    return parseInsightRows(data);
  } catch {
    return null;
  }
}

export async function fetchMetaAdSets(brand = "towish"): Promise<MetaAdSet[] | null> {
  const [META_TOKEN, META_ACCOUNT] = await Promise.all([resolveToken(brand), resolveAccountId(brand)]);
  if (!META_TOKEN || !META_ACCOUNT) return null;
  const params = new URLSearchParams({
    fields: "name,status,daily_budget,insights{spend,impressions,clicks,actions,action_values,cost_per_action_type,purchase_roas}",
    access_token: META_TOKEN,
    limit: "50",
  });
  try {
    const res = await fetch(
      `https://graph.facebook.com/v20.0/act_${META_ACCOUNT}/adsets?${params}`,
      { next: { revalidate: 300 } }
    );
    const data = await res.json();
    return (data?.data ?? []).map((row: Record<string, unknown>) => {
      const ins = (row.insights as { data: Record<string, unknown>[] })?.data?.[0] ?? {};
      const actions = (ins.actions as { action_type: string; value: string }[]) ?? [];
      const purchases = parseInt(
        actions.find((a) => a.action_type === "purchase")?.value ?? "0",
        10
      );
      const purchaseRoas = (ins.purchase_roas as { action_type: string; value: string }[]) ?? [];
      const roas = parseFloat(purchaseRoas.find((r) => r.action_type === "offsite_conversion.fb_pixel_purchase")?.value ?? "0");
      const spend = parseFloat((ins.spend as string) ?? "0");
      return {
        id: row.id as string,
        name: row.name as string,
        status: row.status as string,
        dailyBudget: parseInt((row.daily_budget as string) ?? "0", 10) / 100,
        spend,
        impressions: parseInt((ins.impressions as string) ?? "0", 10),
        clicks: parseInt((ins.clicks as string) ?? "0", 10),
        purchases,
        cpp: purchases > 0 ? spend / purchases : 0,
        roas,
      };
    });
  } catch {
    return null;
  }
}
