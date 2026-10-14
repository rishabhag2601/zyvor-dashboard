import { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { zyvorOnly } from "@/lib/videoGen/route";
import { serveMp4, slug } from "@/lib/videoGen/serveFile";

export const runtime = "nodejs";

// A finished clip. ?download=1 sends it as an attachment.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = await zyvorOnly();
  if ("error" in g) return g.error;
  const id = Number((await params).id);
  const job = await getDb("zyvor").videoJob.findUnique({ where: { id } });
  return serveMp4(req, job?.outputPath ?? "", `${slug(job?.productTitle ?? "", "zyvor-video")}-${id}.mp4`);
}
