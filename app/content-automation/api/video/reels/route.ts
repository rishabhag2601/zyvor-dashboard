import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { zyvorOnly } from "@/lib/videoGen/route";
import { ASPECT_RATIOS, isVeoModel, type VeoModel } from "@/lib/videoGen/config";
import { LimitError } from "@/lib/videoGen/jobs";
import { createReel, ensureReelPoller, estimateReelInr } from "@/lib/videoStudio/reels";
import { StoryboardSchema } from "@/lib/videoStudio/storyboard";

export const runtime = "nodejs";

const MAX_PHOTOS = 6;
const MAX_PHOTO_BYTES = 20 * 1024 * 1024;
const MAX_MUSIC_BYTES = 15 * 1024 * 1024;

// Latest reels with their storyboard, scene clip status and estimated cost.
export async function GET() {
  const g = await zyvorOnly();
  if ("error" in g) return g.error;
  ensureReelPoller();
  const db = getDb("zyvor");
  const reels = await db.videoReel.findMany({ orderBy: { id: "desc" }, take: 20 });
  const jobIds = reels.flatMap((r) => JSON.parse(r.sceneJobIdsJson) as number[]);
  const jobs = await db.videoJob.findMany({ where: { id: { in: jobIds } }, select: { id: true, status: true, error: true, outputPath: true } });
  const byId = new Map(jobs.map((j) => [j.id, j]));
  return NextResponse.json({
    reels: reels.map((r) => {
      const sb = r.storyboardJson ? StoryboardSchema.safeParse(JSON.parse(r.storyboardJson)) : null;
      return {
        id: r.id,
        brief: r.brief,
        aspectRatio: r.aspectRatio,
        model: r.model,
        clipAudio: r.clipAudio,
        photoCount: (JSON.parse(r.photoPathsJson) as string[]).length,
        hasMusic: !!r.musicPath,
        storyboard: sb?.success ? sb.data : null,
        estClipsInr: sb?.success && isVeoModel(r.model) ? estimateReelInr(sb.data, r.model, r.clipAudio) : 0,
        planCostInr: r.planCostInr,
        scenes: (JSON.parse(r.sceneJobIdsJson) as number[]).map((id) => ({ jobId: id, status: byId.get(id)?.status ?? "missing", hasVideo: !!byId.get(id)?.outputPath })),
        status: r.status,
        renderProgress: r.renderProgress,
        hasVideo: !!r.outputPath,
        error: r.error,
        createdAt: r.createdAt,
        finishedAt: r.finishedAt,
      };
    }),
  });
}

// multipart: photos (1-6 files), brief, aspectRatio, model, clipAudio, music (optional audio file)
export async function POST(req: NextRequest) {
  const g = await zyvorOnly();
  if ("error" in g) return g.error;
  const f = await req.formData();
  const brief = String(f.get("brief") ?? "").trim();
  const aspectRatio = String(f.get("aspectRatio") ?? "9:16");
  const model = f.get("model");
  const clipAudio = f.get("clipAudio") === "true";
  if (!brief) return NextResponse.json({ error: "Write a brief first." }, { status: 400 });
  if (!(ASPECT_RATIOS as readonly string[]).includes(aspectRatio)) return NextResponse.json({ error: `Bad aspect ratio: ${aspectRatio}` }, { status: 400 });
  if (!isVeoModel(model)) return NextResponse.json({ error: `Unknown model: ${model}` }, { status: 400 });
  const files = f.getAll("photos").filter((x): x is File => x instanceof File && x.size > 0);
  if (!files.length) return NextResponse.json({ error: "Add at least one product photo." }, { status: 400 });
  if (files.length > MAX_PHOTOS) return NextResponse.json({ error: `At most ${MAX_PHOTOS} photos.` }, { status: 400 });
  for (const file of files) {
    if (file.size > MAX_PHOTO_BYTES) return NextResponse.json({ error: `${file.name} is over 20 MB.` }, { status: 400 });
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return NextResponse.json({ error: `${file.name} must be JPG, PNG or WebP.` }, { status: 400 });
  }
  const music = f.get("music");
  let musicIn: { buf: Buffer; mime: string } | undefined;
  if (music instanceof File && music.size) {
    if (music.size > MAX_MUSIC_BYTES) return NextResponse.json({ error: "Music file is over 15 MB." }, { status: 400 });
    if (!/^audio\/(mpeg|mp3|wav|x-wav|aac|mp4|x-m4a)$/.test(music.type)) return NextResponse.json({ error: `Music must be MP3, WAV or M4A (got ${music.type || "unknown"}).` }, { status: 400 });
    musicIn = { buf: Buffer.from(await music.arrayBuffer()), mime: music.type };
  }
  try {
    const reel = await createReel({
      photos: await Promise.all(files.map(async (file) => ({ buf: Buffer.from(await file.arrayBuffer()), mime: file.type }))),
      music: musicIn,
      brief,
      aspectRatio,
      model: model as VeoModel,
      clipAudio,
      createdBy: g.actor,
    });
    return NextResponse.json({ reel: { id: reel.id } });
  } catch (e) {
    if (e instanceof LimitError) return NextResponse.json({ error: e.message }, { status: 429 });
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
