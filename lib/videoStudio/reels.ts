// Video Studio: photos + brief → Claude storyboard → one Veo clip per scene
// (VideoJob rows, lib/videoGen/jobs.ts) → Remotion render (video-studio/).
// Server-only. Zyvor only.
//
// Status: planning → planned (storyboard ready to edit) → generating (Veo
// clips) → rendering (Remotion) → done; any step can end in failed with the
// real error. A poller moves reels along; it runs at boot (instrumentation.ts)
// so a restart resumes generating reels and re-renders interrupted renders.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { getDb } from "../db";
import { estimateCostInr, isVeoModel, type VeoModel } from "../videoGen/config";
import { LimitError, STORE_DIR, createJob, dailyLimitInr, saveSourceImage, spentTodayInr } from "../videoGen/jobs";
import { StoryboardSchema, planStoryboard, type Storyboard } from "./storyboard";

const db = () => getDb("zyvor");
const REEL_DIR = path.join(STORE_DIR, "reels");
const STUDIO_DIR = path.join(process.cwd(), "video-studio");
const POLL_MS = 15_000;
const END_CARD_SEC = 2.5;

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function estimateReelInr(sb: Storyboard, model: VeoModel, clipAudio: boolean): number {
  return Math.round(sb.scenes.reduce((s, sc) => s + estimateCostInr(model, sc.durationSec, clipAudio), 0) * 100) / 100;
}

export interface NewReel {
  photos: { buf: Buffer; mime: string }[];
  music?: { buf: Buffer; mime: string };
  brief: string;
  aspectRatio: string;
  model: VeoModel;
  clipAudio: boolean;
  createdBy: string;
}

// Off unless VIDEO_STUDIO_ENABLED=true: planning calls the paid Anthropic API,
// which the owner does not use (2026-10-14). The UI hides the Studio too.
function assertStudioEnabled() {
  if (process.env.VIDEO_STUDIO_ENABLED !== "true") throw new Error("Video Studio is turned off (VIDEO_STUDIO_ENABLED is not true).");
}

export async function createReel(r: NewReel) {
  assertStudioEnabled();
  const limit = dailyLimitInr();
  if (!limit) throw new LimitError("VEO_DAILY_LIMIT_INR is not set, so nothing can start.");
  const spent = await spentTodayInr();
  if (spent >= limit) throw new LimitError(`Daily limit reached: ₹${spent.toFixed(2)} of ₹${limit} spent today.`);
  const photoPaths = r.photos.map((p) => saveSourceImage(p.buf, p.mime));
  let musicPath = "";
  if (r.music) {
    fs.mkdirSync(path.join(STORE_DIR, "music"), { recursive: true });
    musicPath = path.join(STORE_DIR, "music", `${Date.now()}-${Math.random().toString(36).slice(2)}.${r.music.mime.includes("wav") ? "wav" : r.music.mime.includes("aac") || r.music.mime.includes("mp4") ? "m4a" : "mp3"}`);
    fs.writeFileSync(musicPath, r.music.buf);
  }
  const reel = await db().videoReel.create({
    data: {
      brief: r.brief,
      aspectRatio: r.aspectRatio,
      model: r.model,
      clipAudio: r.clipAudio,
      photoPathsJson: JSON.stringify(photoPaths),
      musicPath,
      createdBy: r.createdBy,
      status: "planning",
    },
  });
  void plan(reel.id);
  return reel;
}

const planningNow = new Set<number>();

async function plan(id: number) {
  planningNow.add(id);
  const reel = await db().videoReel.findUniqueOrThrow({ where: { id } });
  try {
    const { storyboard, costInr } = await planStoryboard(JSON.parse(reel.photoPathsJson), reel.brief);
    await db().videoReel.update({
      where: { id },
      data: { status: "planned", storyboardJson: JSON.stringify(storyboard), planCostInr: { increment: costInr }, error: "" },
    });
  } catch (e) {
    await db().videoReel.update({ where: { id }, data: { status: "failed", error: `Planning failed (Claude): ${errText(e)}` } });
  } finally {
    planningNow.delete(id);
  }
}

// Ask Claude again (optionally with a new brief). Only before clips exist.
export async function replan(id: number, brief?: string) {
  assertStudioEnabled();
  const reel = await db().videoReel.findUniqueOrThrow({ where: { id } });
  if (reel.status !== "planned" && !(reel.status === "failed" && !reel.storyboardJson)) throw new Error(`Reel is ${reel.status}; it can only be re-planned before generating.`);
  await db().videoReel.update({ where: { id }, data: { status: "planning", brief: brief?.trim() || reel.brief, error: "" } });
  void plan(id);
}

export async function saveStoryboard(id: number, input: unknown, settings: { model?: unknown; clipAudio?: unknown }) {
  const reel = await db().videoReel.findUniqueOrThrow({ where: { id } });
  if (!["planned", "failed", "done"].includes(reel.status)) throw new Error(`Reel is ${reel.status}; wait until it finishes.`);
  const parsed = StoryboardSchema.safeParse(input);
  if (!parsed.success) throw new Error(`Storyboard is not valid: ${parsed.error.message}`);
  const photos = JSON.parse(reel.photoPathsJson) as string[];
  if (parsed.data.scenes.some((s) => s.photoIndex >= photos.length)) throw new Error("A scene uses a photo that does not exist.");
  return db().videoReel.update({
    where: { id },
    data: {
      storyboardJson: JSON.stringify(parsed.data),
      ...(isVeoModel(settings.model) ? { model: settings.model } : {}),
      ...(typeof settings.clipAudio === "boolean" ? { clipAudio: settings.clipAudio } : {}),
    },
  });
}

// Start (or continue) the Veo clips. A scene whose clip already exists with
// the same settings is reused, so a retry only pays for what changed or failed.
export async function produce(id: number, actor: string) {
  const reel = await db().videoReel.findUniqueOrThrow({ where: { id } });
  if (!["planned", "failed", "done"].includes(reel.status)) throw new Error(`Reel is ${reel.status}.`);
  if (!reel.storyboardJson) throw new Error("No storyboard yet.");
  if (!isVeoModel(reel.model)) throw new Error(`Unknown model ${reel.model}`);
  const sb = StoryboardSchema.parse(JSON.parse(reel.storyboardJson));
  const photos = JSON.parse(reel.photoPathsJson) as string[];
  const oldIds = JSON.parse(reel.sceneJobIdsJson) as (number | null)[];
  const oldJobs = await db().videoJob.findMany({ where: { id: { in: oldIds.filter((x): x is number => !!x) } } });

  const plan = sb.scenes.map((sc, i) => {
    const want = { prompt: sc.motionPrompt, sourceImagePath: photos[sc.photoIndex], durationSec: sc.durationSec, model: reel.model, audio: reel.clipAudio };
    const old = oldJobs.find((j) => j.id === oldIds[i]);
    const reusable = old && old.status !== "failed" && old.prompt === want.prompt && old.sourceImagePath === want.sourceImagePath
      && old.durationSec === want.durationSec && old.model === want.model && old.audio === want.audio && old.aspectRatio === reel.aspectRatio;
    return { want, reuse: reusable ? old.id : null };
  });

  const newCost = plan.filter((p) => !p.reuse).reduce((s, p) => s + estimateCostInr(reel.model as VeoModel, p.want.durationSec, p.want.audio), 0);
  const limit = dailyLimitInr();
  const spent = await spentTodayInr();
  if (!limit) throw new LimitError("VEO_DAILY_LIMIT_INR is not set, so nothing can start.");
  if (spent + newCost > limit) {
    throw new LimitError(`Daily limit: ₹${spent.toFixed(2)} spent today + ₹${newCost.toFixed(2)} for these clips is over the ₹${limit} limit.`);
  }

  await db().videoReel.update({ where: { id }, data: { status: "generating", error: "", renderProgress: 0, outputPath: "", finishedAt: null } });
  const ids: number[] = [];
  for (const [i, p] of plan.entries()) {
    if (p.reuse) {
      ids.push(p.reuse);
      continue;
    }
    const job = await createJob({
      productTitle: `Reel #${id} · scene ${i + 1}`,
      sourceImagePath: p.want.sourceImagePath,
      prompt: p.want.prompt,
      model: reel.model as VeoModel,
      aspectRatio: reel.aspectRatio,
      durationSec: p.want.durationSec,
      audio: p.want.audio,
      createdBy: actor,
    });
    ids.push(job.id);
  }
  await db().videoReel.update({ where: { id }, data: { sceneJobIdsJson: JSON.stringify(ids) } });
  ensureReelPoller();
}

// Re-render only (e.g. after editing captions or the offer). Uses the existing clips.
export async function rerender(id: number) {
  const reel = await db().videoReel.findUniqueOrThrow({ where: { id } });
  if (!["done", "failed"].includes(reel.status)) throw new Error(`Reel is ${reel.status}.`);
  await db().videoReel.update({ where: { id }, data: { status: "generating", error: "" } });
  ensureReelPoller();
}

let rendering = false;

async function render(reel: { id: number; storyboardJson: string; aspectRatio: string; clipAudio: boolean; musicPath: string }, clipPaths: string[]) {
  rendering = true;
  const sb = StoryboardSchema.parse(JSON.parse(reel.storyboardJson));
  const work = path.join(REEL_DIR, `work-${reel.id}`);
  const assets = path.join(work, "assets");
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(assets, { recursive: true });
  clipPaths.forEach((p, i) => fs.copyFileSync(p, path.join(assets, `scene-${i}.mp4`)));
  let music: { file: string; volume: number } | undefined;
  if (reel.musicPath && fs.existsSync(reel.musicPath)) {
    const name = `music${path.extname(reel.musicPath)}`;
    fs.copyFileSync(reel.musicPath, path.join(assets, name));
    music = { file: name, volume: 0.6 };
  }
  const portrait = reel.aspectRatio === "9:16";
  const props = {
    width: portrait ? 720 : 1280,
    height: portrait ? 1280 : 720,
    scenes: sb.scenes.map((sc, i) => ({
      clip: `scene-${i}.mp4`,
      durationSec: sc.durationSec,
      ...(sc.caption.trim() ? { caption: { text: sc.caption.trim(), position: sc.captionPosition } } : {}),
    })),
    ...(sb.offer.show ? { offer: { headline: sb.offer.headline, ...(sb.offer.price ? { price: sb.offer.price } : {}), ...(sb.offer.compareAt ? { compareAt: sb.offer.compareAt } : {}) } } : {}),
    endCard: { cta: sb.cta, durationSec: END_CARD_SEC },
    ...(music ? { music } : {}),
    keepClipAudio: reel.clipAudio,
  };
  const propsPath = path.join(work, "props.json");
  fs.writeFileSync(propsPath, JSON.stringify(props));
  const out = path.join(REEL_DIR, `reel-${reel.id}.mp4`);
  const tmpOut = path.join(work, "out.mp4");

  await new Promise<void>((resolve) => {
    const child = spawn(process.execPath, [path.join(STUDIO_DIR, "render.mjs"), propsPath, assets, tmpOut], { cwd: STUDIO_DIR, stdio: ["ignore", "pipe", "pipe"] });
    let errorLine = "";
    let stderr = "";
    let lastSaved = 0;
    let buf = "";
    child.stdout.on("data", (d: Buffer) => {
      buf += d.toString();
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        try {
          const msg = JSON.parse(line) as { progress?: number; error?: string };
          if (msg.error) errorLine = msg.error;
          if (typeof msg.progress === "number" && msg.progress - lastSaved >= 0.05) {
            lastSaved = msg.progress;
            void db().videoReel.update({ where: { id: reel.id }, data: { renderProgress: msg.progress } }).catch(() => {});
          }
        } catch {
          // not one of our JSON lines (Remotion's own logging)
        }
      }
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-2000);
    });
    child.on("close", async (code) => {
      try {
        if (code === 0 && fs.existsSync(tmpOut)) {
          fs.mkdirSync(REEL_DIR, { recursive: true });
          fs.renameSync(tmpOut, out);
          await db().videoReel.update({ where: { id: reel.id }, data: { status: "done", outputPath: out, renderProgress: 1, finishedAt: new Date() } });
        } else {
          const why = errorLine || stderr.trim().split("\n").slice(-3).join(" ") || `render exited with code ${code}`;
          await db().videoReel.update({ where: { id: reel.id }, data: { status: "failed", error: `Render failed (Remotion): ${why}`, finishedAt: new Date() } });
        }
      } finally {
        fs.rmSync(work, { recursive: true, force: true });
        rendering = false;
        resolve();
      }
    });
  });
}

let timer: NodeJS.Timeout | null = null;
let ticking = false;

async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    // A render that was running when the dashboard stopped never finished: run it again.
    if (!rendering) await db().videoReel.updateMany({ where: { status: "rendering" }, data: { status: "generating" } });
    // A plan that was running when the dashboard stopped is lost.
    await db().videoReel.updateMany({
      where: { status: "planning", id: { notIn: [...planningNow] } },
      data: { status: "failed", error: "Planning was interrupted (dashboard restarted). Use Re-plan." },
    });
    const reels = await db().videoReel.findMany({ where: { status: "generating" }, orderBy: { id: "asc" } });
    for (const reel of reels) {
      const ids = JSON.parse(reel.sceneJobIdsJson) as number[];
      const jobs = await db().videoJob.findMany({ where: { id: { in: ids } } });
      const byId = new Map(jobs.map((j) => [j.id, j]));
      const failed = ids.map((jid, i) => ({ i, j: byId.get(jid) })).find(({ j }) => !j || j.status === "failed");
      if (failed) {
        await db().videoReel.update({
          where: { id: reel.id },
          data: { status: "failed", error: `Scene ${failed.i + 1} clip failed: ${failed.j?.error || "clip job missing"}`, finishedAt: new Date() },
        });
        continue;
      }
      const clips = ids.map((jid) => byId.get(jid)?.outputPath ?? "");
      const missing = clips.findIndex((p, i) => byId.get(ids[i])?.status === "done" && !(p && fs.existsSync(p)));
      if (missing >= 0) {
        await db().videoReel.update({ where: { id: reel.id }, data: { status: "failed", error: `Scene ${missing + 1} clip file is missing on disk; edit the scene to generate it again.`, finishedAt: new Date() } });
        continue;
      }
      if (ids.length && ids.every((jid) => byId.get(jid)?.status === "done") && clips.every((p) => p && fs.existsSync(p)) && !rendering) {
        await db().videoReel.update({ where: { id: reel.id }, data: { status: "rendering", renderProgress: 0 } });
        void render(reel, clips);
      }
    }
    const active = await db().videoReel.count({ where: { status: { in: ["generating", "rendering", "planning"] } } });
    if (!active && timer) {
      clearInterval(timer);
      timer = null;
    }
  } catch (e) {
    console.error("[video-studio]", new Date().toISOString(), "poller:", errText(e));
  } finally {
    ticking = false;
  }
}

export function ensureReelPoller() {
  if (timer) return;
  timer = setInterval(tick, POLL_MS);
  timer.unref?.();
  void tick();
}
