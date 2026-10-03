import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { mailboxConfig, notConfiguredMessage } from "@/lib/supportEmail/config";
import { readLastSync } from "@/lib/supportEmail/lastSync";

// Conversations list: inbound mail grouped by sender, newest first.
// view: open (needs a reply) | replied | dismissed | junk | all
const JUNK = new Set(["SPAM", "MARKETING", "AUTOMATED"]);

export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const cfg = mailboxConfig(brand);
  if (!cfg) return NextResponse.json({ configured: false, message: notConfiguredMessage(brand), conversations: [], counts: {} });

  const view = req.nextUrl.searchParams.get("view") ?? "open";
  const q = (req.nextUrl.searchParams.get("q") ?? "").trim().toLowerCase();
  const db = getDb(brand);

  const mails = await db.supportEmail.findMany({
    where: { brand, direction: "in" },
    orderBy: { date: "desc" },
    select: { id: true, fromAddress: true, fromName: true, subject: true, date: true, category: true, status: true, textBody: true, matchedOrdersJson: true, attachmentsJson: true },
  });
  const pending = await db.supportEmailDraft.findMany({ where: { brand, status: { in: ["pending", "failed"] } }, select: { emailId: true, status: true } });
  const draftByEmail = new Map(pending.map((d) => [d.emailId, d.status]));

  type Conv = {
    address: string; name: string; latestId: number; subject: string; snippet: string; date: string;
    category: string; count: number; openCount: number; status: string; draft: string; orders: string[]; attachments: number;
  };
  const convs = new Map<string, Conv>();
  for (const m of mails) {
    const key = m.fromAddress || `(no sender ${m.id})`;
    let c = convs.get(key);
    if (!c) {
      c = {
        address: m.fromAddress, name: m.fromName, latestId: m.id, subject: m.subject,
        snippet: m.textBody.replace(/\s+/g, " ").slice(0, 160), date: m.date.toISOString(),
        category: m.category, count: 0, openCount: 0, status: m.status, draft: "", orders: [], attachments: 0,
      };
      convs.set(key, c);
    }
    c.count++;
    if (m.status === "new") c.openCount++;
    if (!c.draft && draftByEmail.has(m.id)) c.draft = draftByEmail.get(m.id)!;
    for (const o of JSON.parse(m.matchedOrdersJson) as string[]) if (!c.orders.includes(o)) c.orders.push(o);
    c.attachments += (JSON.parse(m.attachmentsJson) as unknown[]).length;
    if (!c.name && m.fromName) c.name = m.fromName;
  }

  const all = [...convs.values()];
  const bucket = (c: Conv) =>
    JUNK.has(c.category) ? "junk" : c.openCount > 0 ? "open" : c.status === "dismissed" ? "dismissed" : "replied";
  const counts = { open: 0, replied: 0, dismissed: 0, junk: 0, all: all.length, drafts: 0 };
  for (const c of all) {
    counts[bucket(c) as "open" | "replied" | "dismissed" | "junk"]++;
    if (c.draft === "pending" && bucket(c) === "open") counts.drafts++;
  }
  let list = view === "all" ? all : all.filter((c) => bucket(c) === view);
  if (q) list = list.filter((c) => `${c.address} ${c.name} ${c.subject} ${c.snippet} ${c.orders.join(" ")}`.toLowerCase().includes(q));

  return NextResponse.json({
    configured: true,
    mailbox: cfg.address,
    lastSync: await readLastSync(brand),
    counts,
    conversations: list.slice(0, 300),
  });
}
