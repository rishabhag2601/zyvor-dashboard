import { NextRequest, NextResponse } from "next/server";
import { trackAgentRun } from "@/lib/aiAgents/pulse";
import { syncMailbox } from "@/lib/supportEmail/sync";
import { saveLastSync } from "@/lib/supportEmail/lastSync";
import { learnFromReplies } from "@/lib/supportAgents/learning";

// Internal-only endpoint for scripts/support-email-sync-cron.mjs, exempted
// from the session middleware (same pattern as ndr-auto-reply-cron): the
// cron has no session, only the shared AUTH_SECRET. Zyvor only for now.
const AUTH_SECRET = process.env.AUTH_SECRET ?? "dev-secret-change-me";

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${AUTH_SECRET}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const r = await trackAgentRun("support-inbox", "Reading the support inbox and drafting replies", () => syncMailbox("zyvor"), (x) => ({
    ok: x.ok,
    summary: x.ok ? `Fetched ${Object.values(x.fetched).reduce((a, b) => a + b, 0)}, drafted ${x.drafted}, auto-sent ${x.autoSent}` : x.error ?? "failed",
  }));
  await saveLastSync("zyvor", r, "cron");
  // Learn from replies the team sent (lib/supportAgents/learning.ts).
  // Separate from the sync result: a learning failure must not mark the
  // mailbox sync failed, but it is logged and shows on the AI Agents page.
  const learning = await trackAgentRun("reply-writer", "Learning from the team's replies", () => learnFromReplies("zyvor"), (x) => ({
    ok: x.failed === 0,
    summary: `Learned from ${x.learned} replies (${x.rulesFrom} lessons)${x.failed ? `, ${x.failed} failed` : ""}`,
  })).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
  if ("error" in learning) console.error("[support-learning]", learning.error);
  return NextResponse.json({ ...r, learning }, { status: r.ok ? 200 : 502 });
}
