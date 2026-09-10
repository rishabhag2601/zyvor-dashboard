import { NextRequest, NextResponse } from "next/server";
import { exec } from "child_process";
import path from "path";

// GET /api/sync/meta-creatives?brand=towish|shukham|all
// Runs meta-sync-creatives.mjs via Claude MCP for one or both ad accounts.
// Separate from /api/sync/meta — creatives don't change daily, so this is
// triggered manually (the "↻ Sync Creatives" button), not on the nightly cron.
export async function GET(req: NextRequest) {
  const brand = req.nextUrl.searchParams.get("brand") ?? "all";
  const scriptPath = path.join(process.cwd(), "scripts", "meta-sync-creatives.mjs");
  const output = await new Promise<string>((resolve, reject) => {
    exec(
      `node "${scriptPath}" ${brand}`,
      { timeout: 540_000, env: process.env, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) reject(new Error(stderr.slice(-500) || err.message));
        else resolve(stdout.trim());
      }
    );
  }).catch((err: Error) => err);

  if (output instanceof Error) {
    return NextResponse.json({ error: "Sync failed", detail: output.message }, { status: 502 });
  }

  try {
    const data = JSON.parse(output);
    const results: { brand: string; creativesSynced: number }[] = data.results ?? [];
    if (results.length === 0) {
      return NextResponse.json({ error: "Sync failed", detail: "Creative fetch returned nothing — check server logs" }, { status: 502 });
    }
    const totalSynced = results.reduce((s, r) => s + r.creativesSynced, 0);
    return NextResponse.json({ ok: true, synced: totalSynced, results });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: "Sync failed", detail: msg }, { status: 502 });
  }
}
