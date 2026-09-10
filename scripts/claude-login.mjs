#!/usr/bin/env node
// One-time claude.ai login. Opens a real Chrome (under Xvfb), you log in via VNC,
// and the session is saved into the profile dir for claude-worker.mjs to reuse.
// Mirrors chatgpt-login.mjs exactly — same Xvfb/VNC setup, different target site.
//
//   scripts/xvfb-up.sh                 # starts Xvfb :99 + x11vnc on :5900
//   DISPLAY=:99 node scripts/claude-login.mjs
//   # then VNC to <server>:5900, log into claude.ai, press Enter here when done
//
// Tunnel VNC from your machine:  ssh -L 5900:localhost:5900 user@server

import { chromium } from "playwright";

const PROFILE = process.env.CLAUDE_PROFILE_DIR || ".claude-profile";
const URL = process.env.CLAUDE_URL || "https://claude.ai/new";
// Best-guess composer selector — verify live and override via SEL_EDITOR if
// claude.ai's DOM differs (same caveat as chatgpt-worker.mjs's SEL_* overrides).
const SEL_EDITOR = process.env.SEL_EDITOR || "div.ProseMirror[contenteditable='true'], div[contenteditable='true']";

const ctx = await chromium.launchPersistentContext(PROFILE, {
  headless: false,
  viewport: { width: 1280, height: 900 },
  args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
});
const page = ctx.pages()[0] || (await ctx.newPage());
await page.goto(URL, { waitUntil: "domcontentloaded" });

console.log(`\nProfile: ${PROFILE}`);
console.log("Browser open on DISPLAY", process.env.DISPLAY || "(none — set DISPLAY=:99)");
console.log("VNC in, log into claude.ai, then press Enter here to save the session…");

process.stdin.resume();
process.stdin.once("data", async () => {
  const ok = await page.$(SEL_EDITOR);
  console.log(ok ? "✓ Composer detected — session looks logged in." : "⚠ Composer not found — may not be logged in (or selector needs updating, see SEL_EDITOR).");
  await ctx.close();
  process.exit(0);
});
