#!/usr/bin/env node
// End-to-end test of the running worker: posts a source photo + prompt to the
// worker's /generate, saves the returned image. Run AFTER login + worker up.
//
//   node scripts/test-worker.mjs --image assets/source/ottoman.jpg \
//        --prompt "Place this exact ottoman in a sunlit Scandinavian living room" \
//        --out assets/generated/test.png

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

// simple flag parse
const a = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith("--")) { a[argv[i].slice(2)] = argv[i + 1]; i++; }
}

const WORKER = process.env.CHATGPT_WORKER_URL || "http://127.0.0.1:8088";
const image = a.image;
const prompt = a.prompt;
const out = a.out || "assets/generated/test.png";
if (!image || !prompt) { console.error("need --image and --prompt"); process.exit(1); }

const mime = image.endsWith(".png") ? "image/png" : image.endsWith(".webp") ? "image/webp" : "image/jpeg";
const imageB64 = (await readFile(image)).toString("base64");

console.log("health:", await (await fetch(`${WORKER}/health`)).text());
console.log("generating… (30–90s)");
const res = await fetch(`${WORKER}/generate`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ prompt, imageB64, mime }),
});
const body = await res.json();
if (!res.ok || !body.b64) { console.error("FAILED:", body.error || res.status); process.exit(1); }
await mkdir(dirname(out), { recursive: true });
await writeFile(out, Buffer.from(body.b64, "base64"));
console.log("✓ saved", out);
