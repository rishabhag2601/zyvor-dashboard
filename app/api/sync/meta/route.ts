import { NextRequest, NextResponse } from "next/server";
import { exec } from "child_process";
import path from "path";
import { upsertMetaMetric } from "@/lib/dailyMetric";
import { getActiveBrand } from "@/lib/activeStore";
import { isLegacyStoreId, isStoreId } from "@/lib/stores";
import { importMetaDaily } from "@/lib/integrations";
import { extractScriptError } from "@/lib/scriptError";

const AUTH_SECRET = process.env.AUTH_SECRET ?? "dev-secret-change-me";

type SyncResult = { brand: string; synced: number; adRows?: number; platformRows?: number };

function runScript(scriptPath: string, args: string[]): Promise<SyncResult[]> {
  return new Promise((resolve, reject) => {
    exec(
      `node "${scriptPath}" ${args.map((a) => `"${a}"`).join(" ")}`,
      { timeout: 540_000, env: process.env, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) { reject(new Error(extractScriptError(stderr, err.message))); return; }
        try {
          const data = JSON.parse(stdout.trim());
          resolve(data.results ?? []);
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      }
    );
  });
}

// GET /api/sync/meta?brand=towish|shukham|zyvor|all (defaults to the active store)
// towish/shukham go via Claude MCP (scripts/meta-sync.mjs); zyvor's real ad
// account isn't MCP-queryable yet, so it goes via direct Graph API with its
// own stored token (scripts/meta-sync-zyvor.mjs) — see lib/meta.ts.
export async function GET(req: NextRequest) {
  const brand = req.nextUrl.searchParams.get("brand") ?? (await getActiveBrand());
  const mcpScript = path.join(process.cwd(), "scripts", "meta-sync.mjs");
  const zyvorScript = path.join(process.cwd(), "scripts", "meta-sync-zyvor.mjs");

  try {
    let results: SyncResult[] = [];
    // Signup stores: direct Graph API daily insights (lib/integrations.ts).
    if (brand !== "all" && !isLegacyStoreId(brand)) {
      if (!isStoreId(brand)) return NextResponse.json({ error: "Unknown store" }, { status: 400 });
      const days = await importMetaDaily(brand, 30);
      if (days == null) return NextResponse.json({ error: "Sync failed", detail: "Meta Ads not connected, or Meta refused the request (see server logs)" }, { status: 502 });
      return NextResponse.json({ ok: true, synced: days, results: [{ brand, synced: days }] });
    }
    if (brand === "zyvor") {
      results = await runScript(zyvorScript, []);
    } else if (brand === "all") {
      const [mcpResults, zyvorResults] = await Promise.all([
        runScript(mcpScript, ["", "", "all"]),
        runScript(zyvorScript, []),
      ]);
      results = [...mcpResults, ...zyvorResults];
    } else {
      results = await runScript(mcpScript, ["", "", brand]);
    }

    if (results.length === 0) {
      return NextResponse.json({ error: "Sync failed", detail: "Meta fetch returned nothing — check server logs" }, { status: 502 });
    }
    const totalSynced = results.reduce((s, r) => s + r.synced, 0);
    return NextResponse.json({ ok: true, synced: totalSynced, results });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: "Sync failed", detail: msg }, { status: 502 });
  }
}

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${AUTH_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json();
  const brand: string = body.brand ?? "towish";
  const rows: { date: string; spend: number; impressions: number; clicks: number; ctr: number; purchases: number; roas: number; reach?: number }[] = body.rows ?? [];

  if (rows.length === 0) return NextResponse.json({ ok: true, synced: 0 });

  for (const m of rows) {
    await upsertMetaMetric(m.date, brand, m.spend, m.impressions, m.clicks, m.ctr, m.purchases, m.roas, m.reach ?? 0);
  }

  return NextResponse.json({ ok: true, synced: rows.length });
}
