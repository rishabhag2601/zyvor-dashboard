import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { classifyAndDraft } from "@/lib/supportEmail/draft";
import { runSupportAgents, supportAgentsEnabled } from "@/lib/supportAgents/pipeline";

// "Draft reply" / "Regenerate": always asks the AI again for this mail,
// optionally with the agent's instruction ("offer an exchange").
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const brand = await getActiveBrand();
  const id = Number((await params).id);
  const body = await req.json().catch(() => ({}));
  const instruction = typeof body.instruction === "string" ? body.instruction.trim().slice(0, 1000) : "";
  const r = supportAgentsEnabled(brand)
    ? await runSupportAgents(brand, id, { draft: true, force: true, instruction: instruction || undefined })
    : await classifyAndDraft(brand, id, { draft: true, force: true, instruction: instruction || undefined });
  if (!r.ok) return NextResponse.json(r, { status: 502 });
  if (!r.drafted) return NextResponse.json({ ...r, ok: false, error: `No draft: the AI classed this mail as ${r.category}. Write a reply by hand instead.` }, { status: 422 });
  return NextResponse.json(r);
}
