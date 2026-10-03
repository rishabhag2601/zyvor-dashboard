import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { sendDraft } from "@/lib/supportEmail/reply";
import { getZyvorSessionUser } from "@/lib/zyvorSession";

// Approve & Send. The only path that sends a support reply.
export async function POST(req: NextRequest, { params }: { params: Promise<{ draftId: string }> }) {
  const brand = await getActiveBrand();
  const id = Number((await params).draftId);
  const body = await req.json().catch(() => ({}));
  const cc = Array.isArray(body.cc) ? body.cc.filter((x: unknown) => typeof x === "string" && x.trim()).map((x: string) => x.trim()) : [];
  const user = await getZyvorSessionUser();
  const r = await sendDraft(
    brand,
    id,
    { subject: String(body.subject ?? ""), body: String(body.body ?? ""), toAddress: String(body.toAddress ?? "").trim(), cc },
    user ? `user:${user.email}` : "user"
  );
  return NextResponse.json(r, { status: r.ok ? 200 : 502 });
}
