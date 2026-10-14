import { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { zyvorOnly } from "@/lib/videoGen/route";
import { serveMp4 } from "@/lib/videoGen/serveFile";

export const runtime = "nodejs";

// The finished reel. ?download=1 sends it as an attachment.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = await zyvorOnly();
  if ("error" in g) return g.error;
  const id = Number((await params).id);
  const reel = await getDb("zyvor").videoReel.findUnique({ where: { id } });
  return serveMp4(req, reel?.outputPath ?? "", `zyvor-reel-${id}.mp4`);
}
