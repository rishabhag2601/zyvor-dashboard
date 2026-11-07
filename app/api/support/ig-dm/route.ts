import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { insideWindow } from "@/lib/igDm/sync";

// Instagram DM inbox: conversations (waiting first) with their latest messages.
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const status = req.nextUrl.searchParams.get("status"); // new | replied | dismissed | all
  const convs = await db.igConversation.findMany({
    where: { brand, ...(status && status !== "all" ? { status } : {}) },
    orderBy: { lastMessageAt: "desc" },
    take: 100,
  });
  const ids = convs.map((c) => c.id);
  const msgs = ids.length ? await db.igMessage.findMany({ where: { brand, conversationId: { in: ids } }, orderBy: { createdTime: "asc" } }) : [];
  const byConv = new Map<string, typeof msgs>();
  for (const m of msgs) {
    if (!byConv.has(m.conversationId)) byConv.set(m.conversationId, []);
    byConv.get(m.conversationId)!.push(m);
  }
  const counts = await db.igConversation.groupBy({ by: ["status"], where: { brand }, _count: { _all: true } });
  return NextResponse.json({
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
    conversations: convs.map((c) => ({
      ...c,
      orders: JSON.parse(c.ordersJson || "[]"),
      canReply: insideWindow(c.lastInboundAt),
      // Drafts answer one customer message; a newer one is drafted on the next sync.
      draftCurrent: c.draftForId !== "" && c.draftForId === c.lastInboundId,
      messages: (byConv.get(c.id) ?? []).slice(-40).map((m) => ({ id: m.id, fromMe: m.fromMe, text: m.text, textEn: m.textEn, attachments: m.attachments ? JSON.parse(m.attachments) : [], createdTime: m.createdTime })),
    })),
  });
}
