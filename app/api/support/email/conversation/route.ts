import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";

// Everything exchanged with one customer address: their mails (INBOX) and
// ours to them (Sent), oldest first, with full headers and bodies, plus the
// drafts on their mails.
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const address = (req.nextUrl.searchParams.get("address") ?? "").trim().toLowerCase();
  if (!address) return NextResponse.json({ error: "address required" }, { status: 400 });
  const db = getDb(brand);

  const mails = await db.supportEmail.findMany({
    where: {
      brand,
      OR: [{ direction: "in", fromAddress: address }, { direction: "out", toJson: { contains: `"${address}"` } }],
    },
    orderBy: { date: "asc" },
  });
  const drafts = await db.supportEmailDraft.findMany({
    where: { brand, emailId: { in: mails.filter((m) => m.direction === "in").map((m) => m.id) } },
    orderBy: { createdAt: "desc" },
  });

  return NextResponse.json({
    address,
    mails: mails.map((m) => ({
      id: m.id,
      direction: m.direction,
      mailbox: m.mailbox,
      messageId: m.messageId,
      inReplyTo: m.inReplyTo,
      from: { address: m.fromAddress, name: m.fromName },
      to: JSON.parse(m.toJson),
      cc: JSON.parse(m.ccJson),
      bcc: JSON.parse(m.bccJson),
      replyTo: JSON.parse(m.replyToJson),
      deliveredTo: m.deliveredTo,
      subject: m.subject,
      date: m.date.toISOString(),
      text: m.textBody,
      html: m.htmlBody,
      headers: JSON.parse(m.headersJson),
      attachments: JSON.parse(m.attachmentsJson),
      size: m.size,
      category: m.category,
      categoryReason: m.categoryReason,
      status: m.status,
      repliedAt: m.repliedAt?.toISOString() ?? null,
      orders: JSON.parse(m.matchedOrdersJson),
    })),
    drafts: drafts.map((d) => ({
      id: d.id,
      emailId: d.emailId,
      toAddress: d.toAddress,
      cc: JSON.parse(d.ccJson),
      subject: d.subject,
      body: d.body,
      status: d.status,
      model: d.model,
      context: JSON.parse(d.contextJson),
      error: d.error,
      createdBy: d.createdBy,
      approvedBy: d.approvedBy,
      sentAt: d.sentAt?.toISOString() ?? null,
      createdAt: d.createdAt.toISOString(),
    })),
  });
}
