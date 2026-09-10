#!/usr/bin/env node
// Free img2img via your ChatGPT subscription, by automating chatgpt.com in a
// real browser (Playwright) — exactly what you do by hand: attach a product
// photo, type a prompt, download the generated image. No API key, $0.
//
// Run this where you can log into ChatGPT (your desktop, or a server with xvfb).
// First run: a browser opens, you log in once. The session persists in the
// profile dir, so later runs reuse it.
//
// Usage:
//   node scripts/chatgpt-img2img.mjs --image assets/source/ottoman.jpg \
//        --prompt "Place this exact ottoman in a sunlit Scandinavian living room" \
//        --out assets/generated/ottoman-scene.png
//
//   # Batch: a JSON file of [{ image, prompt, out }, ...]
//   node scripts/chatgpt-img2img.mjs --manifest scripts/jobs.json
//
// Flags:
//   --image PATH        source/reference product photo (required unless --manifest)
//   --prompt TEXT       generation prompt (required unless --manifest)
//   --out PATH          output PNG path (default assets/generated/<slug>.png)
//   --manifest PATH     JSON array of { image, prompt, out } jobs
//   --headed            show the browser (default: headed; needed for login)
//   --headless          run headless (only works once session is warm + no Cloudflare)
//   --profile DIR       Chrome profile dir (default .chatgpt-profile) — holds login
//   --timeout MS        per-image total budget (default 300000)
//
// Env overrides for selectors (chatgpt.com UI changes over time):
//   CHATGPT_URL, SEL_EDITOR, SEL_FILE_INPUT, SEL_SEND, SEL_RESULT_IMG

import { chromium } from "playwright";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { existsSync } from "node:fs";

const args = parseArgs(process.argv.slice(2));

const CFG = {
  url: process.env.CHATGPT_URL || "https://chatgpt.com/?model=auto",
  profile: args.profile || ".chatgpt-profile",
  headless: args.headless === true && args.headed !== true,
  timeout: Number(args.timeout || 300_000),
  // Best-effort selectors; override via env if ChatGPT changes its DOM.
  editor: process.env.SEL_EDITOR || "#prompt-textarea, div[contenteditable='true']",
  fileInput: process.env.SEL_FILE_INPUT || "input[type='file']",
  send: process.env.SEL_SEND || "button[data-testid='send-button'], button[aria-label='Send prompt']",
  resultImg: process.env.SEL_RESULT_IMG || "img[alt*='Generated' i], img[src*='oaiusercontent'], img[src*='blob:']",
};

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

function slug(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "image";
}

async function loadJobs() {
  if (args.manifest) {
    const jobs = JSON.parse(await readFile(args.manifest, "utf8"));
    if (!Array.isArray(jobs)) throw new Error("--manifest must be a JSON array");
    return jobs.map((j) => ({
      image: j.image,
      prompt: j.prompt,
      out: j.out || join("assets/generated", `${slug(j.prompt)}.png`),
    }));
  }
  if (!args.image || !args.prompt) {
    throw new Error("Need --image and --prompt (or --manifest). See header for usage.");
  }
  return [{ image: args.image, prompt: args.prompt, out: args.out || join("assets/generated", `${slug(args.prompt)}.png`) }];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Wait until network is idle-ish, then ensure we're not on a login/Cloudflare wall.
async function ensureReady(page) {
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  const editor = await page.$(CFG.editor);
  if (!editor) {
    console.log("\n⚠  Composer not found — likely need to log in.");
    console.log("   Log into ChatGPT in the open browser window, then press Enter here…");
    await waitForEnter();
    await page.goto(CFG.url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(CFG.editor, { timeout: 120_000 });
  }
}

function waitForEnter() {
  return new Promise((resolve) => {
    process.stdin.resume();
    process.stdin.once("data", () => { process.stdin.pause(); resolve(); });
  });
}

async function generateOne(page, job) {
  if (!existsSync(job.image)) throw new Error(`source image not found: ${job.image}`);

  // Snapshot existing result-image srcs so we can detect the NEW one.
  const before = new Set(await page.$$eval(CFG.resultImg, (els) => els.map((e) => e.currentSrc || e.src)).catch(() => []));

  // 1) attach product photo (file input is hidden but setInputFiles still works)
  const fileInput = await page.waitForSelector(CFG.fileInput, { state: "attached", timeout: 30_000 });
  await fileInput.setInputFiles(job.image);
  await sleep(1500); // let the attachment thumbnail upload

  // 2) type the prompt into the composer
  const editor = await page.waitForSelector(CFG.editor, { timeout: 30_000 });
  await editor.click();
  await page.keyboard.insertText(job.prompt);
  await sleep(300);

  // 3) submit
  const sendBtn = await page.$(CFG.send);
  if (sendBtn) await sendBtn.click();
  else await page.keyboard.press("Enter");

  // 4) poll for a NEW generated image (gen can take 10–90s+)
  const deadline = Date.now() + CFG.timeout;
  let newSrc = null;
  while (Date.now() < deadline) {
    const srcs = await page.$$eval(CFG.resultImg, (els) => els.map((e) => e.currentSrc || e.src)).catch(() => []);
    newSrc = srcs.find((s) => s && !before.has(s) && !s.startsWith("data:")) || null;
    if (newSrc) break;
    await sleep(2000);
  }
  if (!newSrc) throw new Error(`timed out after ${CFG.timeout}ms waiting for generated image`);

  // 5) fetch the image bytes inside the page (auth cookies apply) and save
  const buf = await page.evaluate(async (src) => {
    const res = await fetch(src);
    const ab = await res.arrayBuffer();
    return Array.from(new Uint8Array(ab));
  }, newSrc);
  await mkdir(dirname(job.out), { recursive: true });
  await writeFile(job.out, Buffer.from(buf));
  return job.out;
}

async function main() {
  const jobs = await loadJobs();
  const ctx = await chromium.launchPersistentContext(CFG.profile, {
    headless: CFG.headless,
    viewport: { width: 1280, height: 900 },
    args: ["--disable-blink-features=AutomationControlled"],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto(CFG.url, { waitUntil: "domcontentloaded" });
  await ensureReady(page);

  let ok = 0, fail = 0;
  for (const job of jobs) {
    try {
      process.stdout.write(`→ ${job.image}  ::  ${job.prompt.slice(0, 50)}…  `);
      const out = await generateOne(page, job);
      console.log(`✓ ${out}`);
      ok++;
    } catch (err) {
      console.log(`✗ ${err.message}`);
      fail++;
    }
    // fresh chat per job so attachments/context don't bleed
    await page.goto(CFG.url, { waitUntil: "domcontentloaded" }).catch(() => {});
    await sleep(1500);
  }

  console.log(`\nDone. ${ok} ok, ${fail} failed.`);
  await ctx.close();
  process.exit(fail && !ok ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
