import Anthropic from "@anthropic-ai/sdk";
// Cross-brand by design (aggregates towish + shukham ads together) — always mainDb,
// not brand-routed. Zyvor has no Meta Ads yet (STORES.zyvor.hasMetaAds === false).
import { mainDb as db } from "@/lib/db";
import fs from "fs";
import path from "path";

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const ACCOUNT_START_DATE = "2026-06-30";
const LOG_DIR = path.join(process.cwd(), "logs", "meta-advisor");

export interface AdHealthEntry {
  id: string;
  name: string;
  brand: string;
  status: string;
  campaignName: string;
  adSetName: string;
  health: "excellent" | "good" | "warning" | "critical";
  score: number;
  spend: number;
  impressions: number;
  clicks: number;
  ctr: number;
  cpm: number;
  cpc: number;
  cpp: number;
  purchases: number;
  reach: number;
  dailyBudget: number;
  dataDate: string;
  health_reason?: string;
}

export interface AdvisorAnalysis {
  date: string;
  analysisDate: string;
  ads: AdHealthEntry[];
  overall_health: "excellent" | "good" | "warning" | "critical";
  summary: string;
  positives: string[];
  negatives: string[];
  actions: string[];
  scaling_suggestions: string[];
  generatedAt: string;
}

const SYSTEM_PROMPT = `You are a senior Meta Ads performance strategist embedded with the Towish team — Indian D2C brands selling on Meta since 2026-06-30.

BRANDS:
- Towish (towish.in): premium handcrafted home decor — round ottomans, poufs, chopping boards. Urban Indian homemakers 25-45.
- Shukham (shukham.com): spiritual products — nazarbattu, malas, murtis, incense, yantras. Devotees, gift buyers.

BENCHMARKS (INR, Indian D2C Meta Ads):
- CTR: <1%=critical, 1-2%=warning, 2-4%=good, >4%=excellent
- CPM: >800=critical, 500-800=warning, 250-500=good, <250=excellent
- CPC: >30=critical, 20-30=warning, 10-20=good, <10=excellent
- CPP: >1200=critical, 800-1200=warning, 400-800=good, <400=excellent

RULES:
1. You are analyzing data for a SPECIFIC DATE passed in each message.
2. Shopify data in the message is for that SAME DATE ONLY — not cumulative.
3. You have access to previous daily logs — use them to track: what actions were suggested, what has improved/worsened, and avoid repeating stale suggestions.
4. Accounts are NEW (started 2026-06-30). Early data (days 1-5) has high variance — note confidence level.
5. In your action items, explicitly reference whether this is a NEW action or a FOLLOW-UP from a previous recommendation.

Respond with valid JSON only — no markdown fences:
{
  "overall_health": "excellent|good|warning|critical",
  "summary": "2-3 sentences: what happened today specifically, referencing previous trends if applicable",
  "ads": [
    {
      "id": "ad id",
      "name": "ad creative name",
      "campaign": "campaign name",
      "brand": "towish|shukham",
      "health": "excellent|good|warning|critical",
      "score": 0-100,
      "health_reason": "one sentence citing the KEY metric driving this rating"
    }
  ],
  "positives": ["specific metric-backed win for today", ...],
  "negatives": ["specific metric-backed concern for today", ...],
  "actions": [
    "P1: [NEW/FOLLOW-UP] Action — why — expected outcome",
    ...
  ],
  "scaling_suggestions": ["only if CTR>3% AND CPP<600 AND purchases>=2 — specific budget/audience suggestion", ...]
}`;

function ensureLogDir() {
  if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
}

function logPath(date: string) {
  return path.join(LOG_DIR, `${date}.txt`);
}

function readPreviousLogs(beforeDate: string, maxDays = 7): string {
  ensureLogDir();
  const logs: string[] = [];
  // Read up to maxDays of previous log files
  for (let i = 1; i <= maxDays; i++) {
    const d = new Date(new Date(beforeDate).getTime() - i * 86400000)
      .toISOString().slice(0, 10);
    if (d < ACCOUNT_START_DATE) break;
    const p = logPath(d);
    if (fs.existsSync(p)) {
      const content = fs.readFileSync(p, "utf8");
      logs.push(`=== Log for ${d} ===\n${content}`);
    }
  }
  return logs.length > 0 ? logs.join("\n\n") : "No previous logs yet.";
}

function saveLog(date: string, analysis: AdvisorAnalysis, rawResponse: string) {
  ensureLogDir();
  const content = [
    `DATE: ${date}`,
    `GENERATED: ${analysis.generatedAt}`,
    `OVERALL HEALTH: ${analysis.overall_health.toUpperCase()}`,
    "",
    `SUMMARY:\n${analysis.summary}`,
    "",
    `ADS ANALYSED:`,
    ...analysis.ads.map((a) =>
      `  - ${a.name} (${a.campaignName}): ${a.health.toUpperCase()} score=${a.score} CTR=${a.ctr.toFixed(2)}% CPM=₹${a.cpm.toFixed(0)} CPC=₹${a.cpc.toFixed(2)} Purchases=${a.purchases} Spend=₹${a.spend.toFixed(2)}${a.health_reason ? ` | ${a.health_reason}` : ""}`
    ),
    "",
    `POSITIVES:\n${analysis.positives.map((p) => `  + ${p}`).join("\n") || "  (none)"}`,
    "",
    `NEGATIVES:\n${analysis.negatives.map((n) => `  - ${n}`).join("\n") || "  (none)"}`,
    "",
    `ACTION ITEMS:\n${analysis.actions.map((a, i) => `  ${i + 1}. ${a}`).join("\n") || "  (none)"}`,
    "",
    `SCALING SUGGESTIONS:\n${analysis.scaling_suggestions.map((s) => `  ^ ${s}`).join("\n") || "  (none)"}`,
    "",
    `RAW CLAUDE RESPONSE:\n${rawResponse}`,
  ].join("\n");
  fs.writeFileSync(logPath(date), content, "utf8");
}

function computeBaseHealth(ad: {
  ctr: number; cpm: number; cpc: number; purchases: number; spend: number;
}): { health: "excellent" | "good" | "warning" | "critical"; score: number } {
  let score = 50;
  if (ad.ctr >= 4) score += 20;
  else if (ad.ctr >= 2) score += 10;
  else if (ad.ctr < 1) score -= 15;

  if (ad.cpm < 250) score += 15;
  else if (ad.cpm < 500) score += 7;
  else if (ad.cpm > 800) score -= 15;

  if (ad.cpc < 10) score += 15;
  else if (ad.cpc < 20) score += 7;
  else if (ad.cpc > 30) score -= 10;

  const cpp = ad.purchases > 0 ? ad.spend / ad.purchases : null;
  if (cpp !== null) {
    if (cpp < 400) score += 20;
    else if (cpp < 800) score += 10;
    else if (cpp > 1200) score -= 20;
  }

  score = Math.max(0, Math.min(100, score));
  return {
    score,
    health: score >= 75 ? "excellent" : score >= 55 ? "good" : score >= 35 ? "warning" : "critical",
  };
}

export async function getOrRunAnalysis(
  forceRefresh = false,
  targetDate?: string
): Promise<AdvisorAnalysis | null> {
  // Use IST date to match meta-sync and client — UTC lags IST by 5h30m.
  const analysisDate = targetDate ?? new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);

  // Cache key is per-date
  const cacheKey = `meta_advisor_cache_${analysisDate}`;

  // Return cache if fresh (< 1 hour) and not forced
  if (!forceRefresh) {
    const cached = await (db as any).setting.findUnique({ where: { key: cacheKey } });
    if (cached) {
      try {
        const parsed = JSON.parse(cached.value);
        const age = Date.now() - new Date(parsed.generatedAt).getTime();
        if (age < 60 * 60 * 1000) return parsed;
      } catch {}
    }
  }

  // ── 1. Fetch ad-level data from DB for the specific date ────────────────
  const adRows = await (db as any).metaAdHealth.findMany({
    where: {
      date: analysisDate,
      entityType: "ad",
    },
    orderBy: [{ brand: "asc" }, { entityName: "asc" }],
  });

  if (adRows.length === 0) {
    // No data for this date — return null so caller can show appropriate message
    return null;
  }

  // ── 2. Fetch Shopify data for the SAME DATE ONLY ────────────────────────
  const shopifyRows = await (db as any).dailyMetric.findMany({
    where: { date: analysisDate },
    orderBy: { brand: "asc" },
  });

  // ── 3. Read previous daily logs for historical context ──────────────────
  const previousLogs = readPreviousLogs(analysisDate, 7);

  // ── 4. Build ad entries (latest metrics) ────────────────────────────────
  const adEntries: AdHealthEntry[] = adRows.map((r: any) => {
    const { health, score } = computeBaseHealth({
      ctr: r.ctr, cpm: r.cpm, cpc: r.cpc, purchases: r.purchases, spend: r.spend,
    });
    return {
      id: r.entityId,
      name: r.entityName,
      brand: r.brand,
      status: r.status,
      campaignName: r.campaignName,
      adSetName: r.adSetName,
      health,
      score,
      spend: r.spend,
      impressions: r.impressions,
      clicks: r.clicks,
      ctr: r.ctr,
      cpm: r.cpm,
      cpc: r.cpc,
      cpp: r.purchases > 0 ? r.spend / r.purchases : 0,
      purchases: r.purchases,
      reach: r.reach,
      dailyBudget: r.dailyBudget,
      dataDate: r.date,
    };
  });

  // ── 5. Build Claude message ─────────────────────────────────────────────
  const daysSinceLaunch = Math.max(1,
    Math.ceil((new Date(analysisDate).getTime() - new Date(ACCOUNT_START_DATE).getTime()) / 86400000) + 1
  );

  const todayMetrics = {
    analysis_for_date: analysisDate,
    day_number: daysSinceLaunch,
    ads: adRows.map((r: any) => ({
      ad_id: r.entityId,
      ad_name: r.entityName,
      campaign: r.campaignName,
      adset: r.adSetName,
      brand: r.brand,
      status: r.status,
      daily_budget_inr: r.dailyBudget,
      spend_inr: parseFloat(r.spend.toFixed(2)),
      impressions: r.impressions,
      clicks: r.clicks,
      ctr_pct: parseFloat(r.ctr.toFixed(2)),
      cpm_inr: parseFloat(r.cpm.toFixed(2)),
      cpc_inr: parseFloat(r.cpc.toFixed(2)),
      purchases: r.purchases,
      cpp_inr: r.purchases > 0 ? parseFloat((r.spend / r.purchases).toFixed(2)) : null,
      reach: r.reach,
    })),
    shopify_same_day: shopifyRows.map((r: any) => ({
      brand: r.brand,
      orders: r.shopifyOrders,
      revenue_inr: r.shopifyRevenue,
      meta_spend_recorded: r.metaSpend,
    })),
  };

  const userMessage = [
    `ANALYSIS DATE: ${analysisDate} (Day ${daysSinceLaunch} since account launch on ${ACCOUNT_START_DATE})`,
    "",
    "TODAY'S META AD DATA (fetched from DB — sourced from Meta API for this specific date):",
    JSON.stringify(todayMetrics, null, 2),
    "",
    "PREVIOUS DAILY LOGS (for context on past actions and trends):",
    previousLogs,
    "",
    `Analyse the data for ${analysisDate} only. Reference previous logs to track progress on past actions. Return JSON only.`,
  ].join("\n");

  // ── 6. Fetch thread history (last 8 exchanges = 16 messages) ────────────
  const threadMessages = await (db as any).metaAdvisorMessage.findMany({
    orderBy: { id: "desc" },
    take: 16,
  });
  threadMessages.reverse();

  const messages: Anthropic.MessageParam[] = [
    ...threadMessages.map((m: any) => ({
      role: m.role as "user" | "assistant",
      content: m.content,
    })),
    { role: "user", content: userMessage },
  ];

  try {
    const response = await client.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 2500,
      system: SYSTEM_PROMPT,
      messages,
    });

    const block = response.content.find((b) => b.type === "text");
    const raw = (block && "text" in block ? block.text : "").replace(/```json|```/g, "").trim();
    const parsed = JSON.parse(raw);

    // ── 7. Store in thread ─────────────────────────────────────────────────
    await (db as any).metaAdvisorMessage.create({
      data: { role: "user", content: userMessage, createdAt: new Date().toISOString() },
    });
    await (db as any).metaAdvisorMessage.create({
      data: { role: "assistant", content: raw, createdAt: new Date().toISOString() },
    });

    // Merge Claude health ratings into computed entries
    const claudeAds: Record<string, { health: string; score: number; health_reason: string; campaign: string }> = {};
    for (const a of parsed.ads ?? []) {
      claudeAds[a.id] = { health: a.health, score: a.score, health_reason: a.health_reason, campaign: a.campaign };
    }
    const mergedAds = adEntries.map((a) => ({
      ...a,
      ...(claudeAds[a.id] ? {
        health: claudeAds[a.id].health as AdHealthEntry["health"],
        score: claudeAds[a.id].score,
        health_reason: claudeAds[a.id].health_reason,
      } : {}),
    }));

    const result: AdvisorAnalysis = {
      date: analysisDate,
      analysisDate,
      ads: mergedAds,
      overall_health: parsed.overall_health ?? "good",
      summary: parsed.summary ?? "",
      positives: parsed.positives ?? [],
      negatives: parsed.negatives ?? [],
      actions: parsed.actions ?? [],
      scaling_suggestions: parsed.scaling_suggestions ?? [],
      generatedAt: new Date().toISOString(),
    };

    // ── 8. Save daily log file ─────────────────────────────────────────────
    saveLog(analysisDate, result, raw);

    // ── 9. Cache per-date ──────────────────────────────────────────────────
    await (db as any).setting.upsert({
      where: { key: cacheKey },
      update: { value: JSON.stringify(result) },
      create: { key: cacheKey, value: JSON.stringify(result) },
    });

    return result;
  } catch (err) {
    console.error("[metaAdvisor] error:", err);
    return {
      date: analysisDate,
      analysisDate,
      ads: adEntries,
      overall_health: "good",
      summary: "Analysis unavailable — showing computed health scores.",
      positives: [],
      negatives: [],
      actions: [],
      scaling_suggestions: [],
      generatedAt: new Date().toISOString(),
    };
  }
}
