import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { zyvorOnly } from "@/lib/videoGen/route";
import { ASPECT_RATIOS, DURATIONS, isVeoModel } from "@/lib/videoGen/config";
import { LimitError, createJob, dailyLimitInr, ensurePoller, saveSourceImage, spentTodayInr } from "@/lib/videoGen/jobs";

export const runtime = "nodejs";

// Jobs list (latest 50) plus today's estimated spend and the limit.
export async function GET() {
  const g = await zyvorOnly();
  if ("error" in g) return g.error;
  ensurePoller();
  const jobs = await getDb("zyvor").videoJob.findMany({ orderBy: { id: "desc" }, take: 50 });
  return NextResponse.json({
    jobs: jobs.map(({ sourceImagePath, outputPath, operationName, ...j }) => ({ ...j, hasSource: !!sourceImagePath, hasVideo: !!outputPath, started: !!operationName })),
    spentTodayInr: await spentTodayInr(),
    dailyLimitInr: dailyLimitInr(),
  });
}

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

// multipart: prompt, model, aspectRatio, durationSec, audio, productTitle,
// and either image (file) or imageUrl (a Shopify CDN product image).
export async function POST(req: NextRequest) {
  const g = await zyvorOnly();
  if ("error" in g) return g.error;
  const f = await req.formData();
  const prompt = String(f.get("prompt") ?? "").trim();
  const model = f.get("model");
  const aspectRatio = String(f.get("aspectRatio") ?? "");
  const durationSec = Number(f.get("durationSec"));
  const audio = f.get("audio") === "true";
  const productTitle = String(f.get("productTitle") ?? "").trim();
  if (!prompt) return NextResponse.json({ error: "Prompt is empty." }, { status: 400 });
  if (!isVeoModel(model)) return NextResponse.json({ error: `Unknown model: ${model}` }, { status: 400 });
  if (!(ASPECT_RATIOS as readonly string[]).includes(aspectRatio)) return NextResponse.json({ error: `Bad aspect ratio: ${aspectRatio}` }, { status: 400 });
  if (!(DURATIONS as readonly number[]).includes(durationSec)) return NextResponse.json({ error: `Bad duration: ${durationSec}` }, { status: 400 });

  let sourceImagePath = "";
  const file = f.get("image");
  const imageUrl = String(f.get("imageUrl") ?? "");
  if (file instanceof File && file.size) {
    if (file.size > MAX_IMAGE_BYTES) return NextResponse.json({ error: "Photo is over 20 MB." }, { status: 400 });
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return NextResponse.json({ error: `Photo must be JPG, PNG or WebP (got ${file.type || "unknown"}).` }, { status: 400 });
    sourceImagePath = saveSourceImage(Buffer.from(await file.arrayBuffer()), file.type);
  } else if (imageUrl) {
    let u: URL;
    try { u = new URL(imageUrl); } catch { return NextResponse.json({ error: "Bad image URL." }, { status: 400 }); }
    if (u.protocol !== "https:" || u.hostname !== "cdn.shopify.com") return NextResponse.json({ error: "Only Shopify product images (cdn.shopify.com) can be used." }, { status: 400 });
    const r = await fetch(u, { signal: AbortSignal.timeout(30_000) });
    const type = r.headers.get("content-type") ?? "";
    if (!r.ok) return NextResponse.json({ error: `Could not download the product image: HTTP ${r.status}` }, { status: 502 });
    if (!/^image\/(jpeg|png|webp)/.test(type)) return NextResponse.json({ error: `Product image is ${type || "an unknown type"}, need JPG, PNG or WebP.` }, { status: 400 });
    sourceImagePath = saveSourceImage(Buffer.from(await r.arrayBuffer()), type);
  }

  try {
    const job = await createJob({ productTitle, sourceImagePath, prompt, model, aspectRatio, durationSec, audio, createdBy: g.actor });
    return NextResponse.json({ job }, { status: job.status === "failed" ? 502 : 200 });
  } catch (e) {
    if (e instanceof LimitError) return NextResponse.json({ error: e.message }, { status: 429 });
    throw e;
  }
}
