#!/usr/bin/env node
// Meta creative sync via Claude MCP — links ads to their creative (video/image/carousel)
// so ad performance (MetaAdHealth) can be joined against creative type + thumbnail.
// Usage: node scripts/meta-sync-creatives.mjs [brand]
//   brand: "towish" | "shukham" | "all" (default: "all")
//
// Unlike meta-sync.mjs this is NOT a daily job — creatives don't change day to day.
// Run manually (via the "↻ Sync Creatives" button) whenever new ad creatives launch.
// Looks at ads active in the last 60 days so it doesn't crawl the full ad history.

import { spawnSync } from "node:child_process";
import { createClient } from "@libsql/client";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dir = dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.DATABASE_PATH ?? join(__dir, "../prisma/dev.db");

const META_ACCOUNTS = {
  towish:  "27780849824935008",
  shukham: "842674085327055",
};

const db = createClient({ url: `file:${DB_PATH}` });

const argBrand = process.argv[2] || "all";
const brandsToSync = argBrand === "all" ? Object.keys(META_ACCOUNTS) : [argBrand];

const todayIST = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const until = todayIST();
const since = (() => {
  const d = new Date();
  d.setDate(d.getDate() - 60);
  return d.toISOString().split("T")[0];
})();

const allSynced = [];

for (const brand of brandsToSync) {
  const accountId = META_ACCOUNTS[brand];
  if (!accountId) {
    console.error(`[meta-sync-creatives] Unknown brand: ${brand}`);
    continue;
  }

  console.error(`[meta-sync-creatives][${brand}] fetching ads ${since} → ${until} (account ${accountId})`);

  // ── Ask Claude to fetch via MCP ─────────────────────────────────────────────
  const prompt = `You have access to the mcp__claude_ai_Meta_ads__ads_get_ad_entities and mcp__claude_ai_Meta_ads__ads_get_creatives tools. For ad_account_id "${accountId}":

CALL 1 (ad → creative link, ads active in the last 60 days):
- Use ads_get_ad_entities with fields: ["id", "name", "creative_id"]
- level: "ad"
- time_range: "{\\"since\\":\\"${since}\\",\\"until\\":\\"${until}\\"}"
- Each ad's "creative_id" field is the creative id — extract it directly, do not guess other field names.

CALL 2 (creative details, only if CALL 1 returned any ads with a creative id):
- Use ads_get_creatives with creative_ids set to the list of unique creative ids found in CALL 1
- fields: ["id", "object_type", "thumbnail_url", "video_id", "image_url", "title", "body"]

After the tool calls, output ONLY one valid JSON object — no markdown, no explanation, no extra text — with exactly this shape:
{
  "ads": [{ "adId": "<string>", "creativeId": "<string>" }],
  "creatives": [{ "creativeId": "<string>", "objectType": "<string>", "thumbnailUrl": "<string>", "videoId": "<string>", "imageUrl": "<string>", "title": "<string>", "body": "<string>" }]
}

Conversion rules:
- Skip ads with no creative id — do not include them in "ads".
- Leave any missing string field ("thumbnailUrl", "videoId", "imageUrl", "title", "body") as "".
- If a tool call returns nothing, use an empty array for that key.`;

  // Inherit the real ambient HOME (needed for claude CLI to find its trust/
  // session config) — don't hardcode a deploy-specific user's home dir here.
  const claudeEnv = { ...process.env };
  delete claudeEnv.ANTHROPIC_API_KEY;

  const result = spawnSync(
    "claude",
    ["-p", prompt, "--allowedTools", "mcp__claude_ai_Meta_ads__ads_get_ad_entities,mcp__claude_ai_Meta_ads__ads_get_creatives"],
    {
      encoding: "utf8",
      env: claudeEnv,
      // Two sequential tool calls (ad list + batched creative lookup) run
      // longer than meta-sync.mjs's single-prompt 4-call sync — give it more room.
      timeout: 480_000,
      maxBuffer: 10 * 1024 * 1024,
    }
  );

  if (result.error || result.status !== 0) {
    console.error(`[meta-sync-creatives][${brand}] claude failed:`, result.error?.message ?? result.stderr);
    continue;
  }

  const output = result.stdout.trim();
  const jsonMatch = output.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    console.error(`[meta-sync-creatives][${brand}] no JSON object in output:\n`, output.slice(0, 500));
    continue;
  }

  let data;
  try {
    data = JSON.parse(jsonMatch[0]);
  } catch (e) {
    console.error(`[meta-sync-creatives][${brand}] JSON parse failed:`, e.message);
    continue;
  }

  const ads = data.ads ?? [];
  const creativeById = Object.fromEntries((data.creatives ?? []).map((c) => [c.creativeId, c]));

  // ── Upsert into DB ──────────────────────────────────────────────────────────
  const now = new Date().toISOString();
  let creativesSynced = 0;
  let adSkipped = 0;
  for (const a of ads) {
    if (!a.adId || !a.creativeId) {
      adSkipped++;
      continue;
    }
    const c = creativeById[a.creativeId] ?? {};
    await db.execute({
      sql: `INSERT INTO MetaCreative (brand, adId, creativeId, objectType, thumbnailUrl, videoId, imageUrl, title, body, updatedAt)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(brand, adId) DO UPDATE SET
              creativeId   = excluded.creativeId,
              objectType   = excluded.objectType,
              thumbnailUrl = excluded.thumbnailUrl,
              videoId      = excluded.videoId,
              imageUrl     = excluded.imageUrl,
              title        = excluded.title,
              body         = excluded.body,
              updatedAt    = excluded.updatedAt`,
      args: [
        brand, a.adId, a.creativeId,
        c.objectType ?? "", c.thumbnailUrl ?? "", c.videoId ?? "",
        c.imageUrl ?? "", c.title ?? "", c.body ?? "", now,
      ],
    });
    creativesSynced++;
  }
  if (creativesSynced > 0) console.error(`[meta-sync-creatives][${brand}] ✓ ${creativesSynced} creative rows`);
  if (adSkipped > 0) console.error(`[meta-sync-creatives][${brand}] ⚠ skipped ${adSkipped} ads missing creative id`);

  allSynced.push({ brand, creativesSynced });
}

db.close();
console.log(JSON.stringify({ ok: true, results: allSynced }));
