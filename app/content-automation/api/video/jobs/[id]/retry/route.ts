import { NextResponse } from "next/server";
import { zyvorOnly } from "@/lib/videoGen/route";
import { LimitError, retryJob } from "@/lib/videoGen/jobs";

export const runtime = "nodejs";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const g = await zyvorOnly();
  if ("error" in g) return g.error;
  try {
    const job = await retryJob(Number((await params).id), g.actor);
    return NextResponse.json({ job }, { status: job.status === "failed" ? 502 : 200 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: e instanceof LimitError ? 429 : 400 });
  }
}
