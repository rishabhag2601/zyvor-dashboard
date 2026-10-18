import { mainDb } from "../db";
import type { StoreId } from "../stores";

// The store's own policy pages, read live from the storefront (Shopify's
// public /pages.json), so the Reply Writer always decides on the policy the
// customer can read. Cached for an hour in memory. The last good copy is kept
// in Setting("{brand}:support_policies") so a storefront outage does not stop
// replies; with neither, this throws and the agents hold the mail.

const STOREFRONT: Partial<Record<StoreId, string>> = { zyvor: "https://zyvor.fashion" };
// Page handles of the policies the agents follow, by topic.
const POLICY_PAGES: Partial<Record<StoreId, Record<string, string>>> = {
  zyvor: {
    "RETURN & EXCHANGE POLICY": "return-exchange-policy-zyvor",
    "WARRANTY POLICY": "warranty-policy",
    "SHIPPING POLICY": "shipping-policy-zyvor",
  },
};
const CACHE_MS = 60 * 60_000;

export interface PolicyText {
  fetchedAt: string;
  source: "live" | "saved";
  sections: { title: string; text: string }[];
}

const cache = new Map<StoreId, { at: number; value: PolicyText }>();

function htmlToText(html: string): string {
  return html
    .replace(/<(br|\/p|\/li|\/h\d|\/div)[^>]*>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&rsquo;|&lsquo;/g, "'")
    .replace(/&quot;|&ldquo;|&rdquo;/g, '"')
    .replace(/&ndash;/g, "–")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

async function fetchLive(brand: StoreId): Promise<PolicyText> {
  const base = STOREFRONT[brand];
  const pages = POLICY_PAGES[brand];
  if (!base || !pages) throw new Error(`no policy pages configured for ${brand}`);
  const res = await fetch(`${base}/pages.json?limit=250`, { headers: { "User-Agent": "Mozilla/5.0 (support-agent)" }, signal: AbortSignal.timeout(10_000), cache: "no-store" });
  if (!res.ok) throw new Error(`storefront pages.json HTTP ${res.status}`);
  const data = (await res.json()) as { pages?: { handle: string; body_html: string }[] };
  const sections = Object.entries(pages).map(([title, handle]) => {
    const page = data.pages?.find((p) => p.handle === handle);
    if (!page) throw new Error(`policy page "${handle}" not found on the storefront`);
    return { title, text: htmlToText(page.body_html) };
  });
  return { fetchedAt: new Date().toISOString(), source: "live", sections };
}

export async function getPolicies(brand: StoreId): Promise<PolicyText> {
  const hit = cache.get(brand);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const key = `${brand}:support_policies`;
  try {
    const value = await fetchLive(brand);
    cache.set(brand, { at: Date.now(), value });
    await mainDb.setting.upsert({ where: { key }, update: { value: JSON.stringify(value) }, create: { key, value: JSON.stringify(value) } });
    return value;
  } catch (err) {
    const saved = await mainDb.setting.findUnique({ where: { key } });
    if (!saved) throw new Error(`store policy unavailable: ${err instanceof Error ? err.message : String(err)}`);
    const value = { ...(JSON.parse(saved.value) as PolicyText), source: "saved" as const };
    console.warn(`[support-agents] using saved policy copy from ${value.fetchedAt}: ${err instanceof Error ? err.message : String(err)}`);
    cache.set(brand, { at: Date.now(), value });
    return value;
  }
}

export function policyBlock(p: PolicyText): string {
  return p.sections.map((s) => `=== ${s.title} ===\n${s.text}`).join("\n\n");
}
