#!/usr/bin/env node
// One-time ChatGPT login. Opens a real Chrome (under Xvfb), you log in via VNC,
// and the session is saved into the profile dir for the worker to reuse.
//
//   scripts/xvfb-up.sh                 # starts Xvfb :99 + x11vnc on :5900
//   DISPLAY=:99 node scripts/chatgpt-login.mjs
//   # then VNC to <server>:5900, log into chatgpt.com, press Enter here when done
//
// Tunnel VNC from your machine:  ssh -L 5900:localhost:5900 user@server

import { chromium } from "playwright";

const PROFILE = process.env.CHATGPT_PROFILE_DIR || ".chatgpt-profile";
const URL = process.env.CHATGPT_URL || "https://chatgpt.com/";

const ctx = await chromium.launchPersistentContext(PROFILE, {
  headless: false,
  viewport: { width: 1280, height: 900 },
  args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
});
const page = ctx.pages()[0] || (await ctx.newPage());
await page.goto(URL, { waitUntil: "domcontentloaded" });

console.log(`\nProfile: ${PROFILE}`);
console.log("Browser open on DISPLAY", process.env.DISPLAY || "(none — set DISPLAY=:99)");
console.log("VNC in, log into ChatGPT, then press Enter here to save the session…");

process.stdin.resume();
process.stdin.once("data", async () => {
  const ok = await page.$("#prompt-textarea, div[contenteditable='true']");
  console.log(ok ? "✓ Composer detected — session looks logged in." : "⚠ Composer not found — may not be logged in.");
  await ctx.close();
  process.exit(0);
});
