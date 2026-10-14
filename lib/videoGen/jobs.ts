// Content → Video Generation: Veo on Vertex AI. Server-only. Zyvor only.
//
// A generation takes 1-3 minutes, so no HTTP request waits for it:
// createJob() starts the Vertex long-running operation and stores its name,
// and an in-process poller (every 15s) checks every "running" row until it
// is done or failed. ensurePoller() runs at boot (instrumentation.ts) and on
// every API call, so jobs started before a restart are picked up again.
//
// Auth: GOOGLE_APPLICATION_CREDENTIALS (service-account key, outside the
// repo), VEO_PROJECT, VEO_LOCATION. Videos and source photos are stored under
// VIDEO_STORE_DIR (default /root/zyvor-media), outside the repo, and served
// only through the authenticated /content-automation/api/video routes.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { GenerateVideosOperation, GoogleGenAI } from "@google/genai";
import { getDb } from "../db";
import { RESOLUTION, estimateCostInr, type VeoModel } from "./config";

const db = () => getDb("zyvor");

export const STORE_DIR = process.env.VIDEO_STORE_DIR || "/root/zyvor-media";
const VIDEO_DIR = path.join(STORE_DIR, "videos");
const SOURCE_DIR = path.join(STORE_DIR, "video-sources");
const POLL_MS = 15_000;
const GIVE_UP_MS = 30 * 60_000;

let client: GoogleGenAI | null = null;
function veo(): GoogleGenAI {
  if (client) return client;
  const missing = ["GOOGLE_APPLICATION_CREDENTIALS", "VEO_PROJECT", "VEO_LOCATION"].filter((k) => !process.env[k]);
  if (missing.length) throw new Error(`Video generation is not set up: missing ${missing.join(", ")} in .env.local`);
  client = new GoogleGenAI({ vertexai: true, project: process.env.VEO_PROJECT, location: process.env.VEO_LOCATION });
  return client;
}

export function dailyLimitInr(): number {
  const v = Number(process.env.VEO_DAILY_LIMIT_INR);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

// Start of today in IST, as a UTC Date.
function istDayStart(now = new Date()): Date {
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - 5.5 * 3600_000);
}

// Estimated spend today (IST): every Veo job that reached Google and did not fail
// before starting. A job that failed after starting may still be billed,
// so failed rows with an operationName count too.
export async function spentTodayInr(): Promise<number> {
  const rows = await db().videoJob.findMany({
    where: { createdAt: { gte: istDayStart() }, OR: [{ status: { not: "failed" } }, { operationName: { not: "" } }] },
    select: { estCostInr: true },
  });
  // Claude storyboard costs for Video Studio reels count too.
  const plans = await db().videoReel.aggregate({ where: { createdAt: { gte: istDayStart() } }, _sum: { planCostInr: true } });
  return Math.round((rows.reduce((s, r) => s + r.estCostInr, 0) + (plans._sum.planCostInr ?? 0)) * 100) / 100;
}

export function saveSourceImage(buf: Buffer, mime: string): string {
  fs.mkdirSync(SOURCE_DIR, { recursive: true });
  const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
  const p = path.join(SOURCE_DIR, `${randomUUID()}.${ext}`);
  fs.writeFileSync(p, buf);
  return p;
}

function mimeFor(p: string): string {
  return p.endsWith(".png") ? "image/png" : p.endsWith(".webp") ? "image/webp" : "image/jpeg";
}

function errText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "object" && e) {
    const o = e as Record<string, unknown>;
    if (typeof o.message === "string") return o.code != null ? `${o.code}: ${o.message}` : o.message;
    return JSON.stringify(e);
  }
  return String(e);
}

export interface NewJob {
  productTitle: string;
  sourceImagePath: string;
  prompt: string;
  model: VeoModel;
  aspectRatio: string;
  durationSec: number;
  audio: boolean;
  createdBy: string;
}

export class LimitError extends Error {}

// Checks the daily limit, stores the job, starts the Vertex operation.
// A start failure is stored on the job (status failed) and returned as such.
export async function createJob(j: NewJob) {
  const est = estimateCostInr(j.model, j.durationSec, j.audio);
  const limit = dailyLimitInr();
  const spent = await spentTodayInr();
  if (!limit) throw new LimitError("VEO_DAILY_LIMIT_INR is not set, so no job can start.");
  if (spent + est > limit) {
    throw new LimitError(`Daily limit reached: ₹${spent.toFixed(2)} estimated today + ₹${est.toFixed(2)} for this job is over the ₹${limit} limit.`);
  }
  const job = await db().videoJob.create({ data: { ...j, estCostInr: est, status: "queued" } });
  return startJob(job.id);
}

export async function startJob(id: number) {
  const job = await db().videoJob.findUniqueOrThrow({ where: { id } });
  try {
    const image = job.sourceImagePath
      ? { imageBytes: fs.readFileSync(job.sourceImagePath).toString("base64"), mimeType: mimeFor(job.sourceImagePath) }
      : undefined;
    const op = await veo().models.generateVideos({
      model: job.model,
      prompt: job.prompt,
      image,
      config: {
        numberOfVideos: 1,
        aspectRatio: job.aspectRatio,
        durationSeconds: job.durationSec,
        resolution: RESOLUTION,
        generateAudio: job.audio,
        personGeneration: "allow_adult",
        labels: { app: "zyvor-dashboard", job: String(job.id) },
      },
    });
    if (!op.name) throw new Error("Vertex returned no operation name");
    const updated = await db().videoJob.update({ where: { id }, data: { status: "running", operationName: op.name, error: "" } });
    ensurePoller();
    return updated;
  } catch (e) {
    return db().videoJob.update({ where: { id }, data: { status: "failed", error: `Start failed: ${errText(e)}`, finishedAt: new Date() } });
  }
}

// Retry = a new job with the same settings (the old row keeps its history).
export async function retryJob(id: number, createdBy: string) {
  const old = await db().videoJob.findUniqueOrThrow({ where: { id } });
  if (old.sourceImagePath && !fs.existsSync(old.sourceImagePath)) throw new Error("The source photo for this job is gone; start a new job.");
  return createJob({
    productTitle: old.productTitle,
    sourceImagePath: old.sourceImagePath,
    prompt: old.prompt,
    model: old.model as VeoModel,
    aspectRatio: old.aspectRatio,
    durationSec: old.durationSec,
    audio: old.audio,
    createdBy,
  });
}

async function pollOne(job: { id: number; operationName: string; createdAt: Date }) {
  const op = new GenerateVideosOperation();
  op.name = job.operationName;
  let cur: GenerateVideosOperation;
  try {
    cur = await veo().operations.getVideosOperation({ operation: op });
  } catch (e) {
    // A failed status check is not a failed job; give up only after GIVE_UP_MS.
    console.error("[video-gen]", new Date().toISOString(), `poll job ${job.id}:`, errText(e));
    if (Date.now() - job.createdAt.getTime() > GIVE_UP_MS) {
      await db().videoJob.update({ where: { id: job.id }, data: { status: "failed", error: `Status check kept failing: ${errText(e)}`, finishedAt: new Date() } });
    }
    return;
  }
  if (!cur.done) {
    if (Date.now() - job.createdAt.getTime() > GIVE_UP_MS) {
      await db().videoJob.update({ where: { id: job.id }, data: { status: "failed", error: "Google did not finish within 30 minutes (it may still be billed).", finishedAt: new Date() } });
    }
    return;
  }
  const fail = (error: string) => db().videoJob.update({ where: { id: job.id }, data: { status: "failed", error, finishedAt: new Date() } });
  if (cur.error) return fail(`Google: ${errText(cur.error)}`);
  const video = cur.response?.generatedVideos?.[0]?.video;
  if (!video) {
    const reasons = cur.response?.raiMediaFilteredReasons?.join("; ");
    return fail(reasons ? `Google filtered the video: ${reasons}` : `Google returned no video: ${JSON.stringify(cur.response ?? {})}`);
  }
  if (!video.videoBytes) return fail(`Google returned the video as ${video.uri ?? "a URI"} instead of bytes; not supported.`);
  fs.mkdirSync(VIDEO_DIR, { recursive: true });
  const out = path.join(VIDEO_DIR, `job-${job.id}.mp4`);
  fs.writeFileSync(out, Buffer.from(video.videoBytes, "base64"));
  await db().videoJob.update({ where: { id: job.id }, data: { status: "done", outputPath: out, finishedAt: new Date(), error: "" } });
}

let timer: NodeJS.Timeout | null = null;
let polling = false;

async function tick() {
  if (polling) return;
  polling = true;
  try {
    // A job left "queued" means the process stopped between saving it and starting it.
    await db().videoJob.updateMany({
      where: { status: "queued", operationName: "", createdAt: { lt: new Date(Date.now() - 5 * 60_000) } },
      data: { status: "failed", error: "Interrupted before it reached Google (dashboard restarted). Not billed; retry it.", finishedAt: new Date() },
    });
    const running = await db().videoJob.findMany({ where: { status: "running", operationName: { not: "" } } });
    for (const j of running) await pollOne(j);
    if (!running.length && timer) {
      clearInterval(timer);
      timer = null;
    }
  } catch (e) {
    console.error("[video-gen]", new Date().toISOString(), "poller:", errText(e));
  } finally {
    polling = false;
  }
}

// Starts the poller if it is not running. It stops itself when nothing is running.
export function ensurePoller() {
  if (timer) return;
  timer = setInterval(tick, POLL_MS);
  timer.unref?.();
  void tick();
}
