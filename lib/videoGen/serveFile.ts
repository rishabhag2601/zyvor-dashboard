// Streams a stored MP4 with Range support (so the player can seek). Server-only.
import fs from "node:fs";
import { Readable } from "node:stream";
import { NextRequest, NextResponse } from "next/server";

export function serveMp4(req: NextRequest, filePath: string, downloadName: string): NextResponse {
  if (!filePath || !fs.existsSync(filePath)) return NextResponse.json({ error: "Video not found." }, { status: 404 });
  const size = fs.statSync(filePath).size;
  const headers: Record<string, string> = { "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Cache-Control": "private, max-age=3600" };
  if (req.nextUrl.searchParams.get("download")) headers["Content-Disposition"] = `attachment; filename="${downloadName}"`;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start > end || start >= size) return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    return new NextResponse(Readable.toWeb(fs.createReadStream(filePath, { start, end })) as ReadableStream, {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
    });
  }
  return new NextResponse(Readable.toWeb(fs.createReadStream(filePath)) as ReadableStream, { headers: { ...headers, "Content-Length": String(size) } });
}

export function slug(s: string, fallback: string): string {
  return s.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || fallback;
}
