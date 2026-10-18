import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";

// Action Pending: accepted returns / exchanges / refunds / replacements the
// support agents (or staff) promised a customer, for staff to carry out by
// hand. ?status=open (default) | done | dismissed | all.
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const want = req.nextUrl.searchParams.get("status") ?? "open";
  const db = getDb(brand);
  const where = { brand, actionStatus: want === "all" ? { in: ["open", "done", "dismissed"] } : want };
  const [cases, counts] = await Promise.all([
    db.supportCase.findMany({ where, orderBy: { createdAt: "desc" }, take: 200 }),
    db.supportCase.groupBy({ by: ["actionStatus"], where: { brand, actionStatus: { in: ["open", "done", "dismissed"] } }, _count: { _all: true } }),
  ]);
  const emails = await db.supportEmail.findMany({ where: { id: { in: cases.map((c) => c.emailId) } }, select: { id: true, subject: true, fromName: true, date: true } });
  const drafts = await db.supportEmailDraft.findMany({ where: { id: { in: cases.map((c) => c.draftId).filter((x): x is number => x != null) } }, select: { id: true, body: true, sentAt: true, approvedBy: true } });
  return NextResponse.json({
    counts: Object.fromEntries(counts.map((c) => [c.actionStatus, c._count._all])),
    actions: cases.map((c) => {
      const e = emails.find((x) => x.id === c.emailId);
      const d = drafts.find((x) => x.id === c.draftId);
      const vision = JSON.parse(c.visionJson) as { ran?: boolean; summary?: string; condition?: string; damageKind?: string; confidence?: number };
      return {
        id: c.id,
        orderName: c.orderName,
        customerEmail: c.customerEmail,
        customerName: e?.fromName ?? "",
        subject: e?.subject ?? "",
        intent: c.intent,
        actionType: c.actionType,
        fee: c.fee,
        policyClause: c.policyClause,
        summary: c.summary,
        confidence: c.confidence,
        vision: vision.ran ? { summary: vision.summary ?? "", condition: vision.condition ?? "", damageKind: vision.damageKind ?? "", confidence: vision.confidence ?? 0 } : null,
        reply: d?.body ?? "",
        sentAt: d?.sentAt?.toISOString() ?? null,
        sentBy: d?.approvedBy ?? "",
        status: c.actionStatus,
        note: c.actionNote,
        resolvedBy: c.resolvedBy,
        resolvedAt: c.resolvedAt?.toISOString() ?? null,
        createdAt: c.createdAt.toISOString(),
      };
    }),
  });
}
