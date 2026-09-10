#!/usr/bin/env node
// One-time Instagram login. Saves session to .instagram-profile/ so
// instagram-worker.mjs can post without re-logging in.
//
// Run once:
//   node scripts/instagram-login.mjs
// Log in to Instagram in the browser that opens, then press Enter here.

import { chromium } from "playwright";
import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";

const PROFILE = process.env.INSTAGRAM_PROFILE_DIR || ".instagram-profile";

const ctx = await chromium.launchPersistentContext(PROFILE, {
  headless: false,
  viewport: { width: 1280, height: 900 },
  args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
});

const page = ctx.pages()[0] || (await ctx.newPage());
await page.goto("https://www.instagram.com/accounts/login/", { waitUntil: "domcontentloaded" });

console.log("[instagram-login] Browser opened. Log in to Instagram, then press Enter here.");
const rl = readline.createInterface({ input: stdin, output: stdout });
await rl.question("");
rl.close();

await ctx.close();
console.log("[instagram-login] Session saved to", PROFILE);
