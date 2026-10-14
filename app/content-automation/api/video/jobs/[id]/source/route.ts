import fs from "node:fs";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { zyvorOnly } from "@/lib/videoGen/route";

export const runtime = "nodejs";

// The job's source photo (thumbnail in the jobs list).
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const g = await zyvorOnly();
  if ("error" in g) return g.error;
  const job = await getDb("zyvor").videoJob.findUnique({ where: { id: Number((await params).id) } });
  if (!job?.sourceImagePath || !fs.existsSync(job.sourceImagePath)) return NextResponse.json({ error: "No source photo." }, { status: 404 });
  const p = job.sourceImagePath;
  const type = p.endsWith(".png") ? "image/png" : p.endsWith(".webp") ? "image/webp" : "image/jpeg";
  return new NextResponse(fs.readFileSync(p), { headers: { "Content-Type": type, "Cache-Control": "private, max-age=86400" } });
}
