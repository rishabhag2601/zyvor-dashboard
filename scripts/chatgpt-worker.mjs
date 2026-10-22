#!/usr/bin/env node
// Long-running browser worker. Holds ONE logged-in Chrome (Playwright) pointed at
// chatgpt.com under a virtual display (Xvfb), and exposes a tiny localhost HTTP
// API the dashboard calls. Does img2img exactly as a human does in the UI:
// attach the product photo + paste Claude's prompt → generate → download.
//
// No API key. Uses your ChatGPT subscription via the persisted browser session.
//
// Start (after `scripts/xvfb-up.sh` and a one-time `chatgpt-login.mjs`):
//   DISPLAY=:99 node scripts/chatgpt-worker.mjs
//
// HTTP API (bind 127.0.0.1 only):
//   GET  /health          -> { ok, loggedIn }
//   POST /generate        -> body { prompt, imageB64, mime } -> { b64 }  (PNG)
//
// Env:
//   PORT (default 8088), CHATGPT_PROFILE_DIR (default .chatgpt-profile),
//   CHATGPT_URL, GEN_TIMEOUT_MS (default 300000), and SEL_* selector overrides.

import { chromium } from "playwright";
import http from "node:http";
import { existsSync, rmSync } from "node:fs";

const PORT = Number(process.env.PORT || 8088);
// Bind host: 127.0.0.1 for local-only; 0.0.0.0 so the dockerized dashboard can
// reach it via host.docker.internal. Ensure your firewall/SG blocks 8088 externally.
const BIND = process.env.BIND || "127.0.0.1";
const PROFILE = process.env.CHATGPT_PROFILE_DIR || ".chatgpt-profile";
const URL = process.env.CHATGPT_URL || "https://chatgpt.com/?model=auto";
const GEN_TIMEOUT = Number(process.env.GEN_TIMEOUT_MS || 300_000);
// Limit parallel Chrome renderer tabs to avoid OOM on low-RAM servers.
const MAX_CONCURRENCY = Number(process.env.MAX_CONCURRENCY || 1);

const SEL = {
  // 2026-10-08: chatgpt.com's composer is now a ProseMirror div with no id
  // (a plain #pending-home-input textarea shows while the app loads; typing
  // into that one is lost). Old id kept in case the layout comes back.
  editor: process.env.SEL_EDITOR || "#prompt-textarea, div.ProseMirror[contenteditable='true']",
  fileInput: process.env.SEL_FILE_INPUT || "input[type='file']",
  send: process.env.SEL_SEND || "button[data-testid='send-button'], button[aria-label='Send prompt'], button[aria-label='Send']",
  resultImg: process.env.SEL_RESULT_IMG || "img[alt*='Generated' i], img[src*='oaiusercontent'], img[src*='blob:']",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Conversation turns. The 2026-10-08 layout dropped data-message-author-role;
// turns are now marked data-content-search-unit-key="...:user" / "...:assistant".
const USER_TURN_SEL = "[data-message-author-role='user'], [data-content-search-unit-key$=':user']";
const ASSISTANT_TURN_SEL = "[data-message-author-role='assistant'], [data-content-search-unit-key$=':assistant']";

// Account-level throttle: ChatGPT rejects rapid image requests with an error
// bubble ("Too many requests", "creating images too quickly", …) and never
// returns an image — without detection we burn the full GEN_TIMEOUT waiting.
const RATE_LIMIT_RE = /too many requests|creating images too (?:quickly|fast)|(?:hit|reached) (?:our|your|the) [^.\n]{0,40}limit|image generation limit|wait before (?:creating|generating)|try again (?:later|in \d)|unable to (?:create|generate) (?:any )?more images/i;

// Scan only assistant turns so the user's own prompt text can't false-match.
async function detectRateLimit(pg) {
  try {
    const text = await pg.evaluate((sel) => {
      const turns = document.querySelectorAll(sel);
      const last = turns[turns.length - 1];
      return last ? last.innerText : "";
    }, ASSISTANT_TURN_SEL);
    const m = text.match(RATE_LIMIT_RE);
    return m ? m[0] : null;
  } catch { return null; }
}

async function countUserTurns(pg) {
  try {
    return await pg.evaluate((sel) => document.querySelectorAll(sel).length, USER_TURN_SEL);
  } catch { return -1; }
}

// Characters left in the composer; -1 if it can't be found.
async function composerTextLength(pg) {
  try {
    return await pg.evaluate((sel) => {
      const el = document.querySelector(sel);
      return el ? (el.value ?? el.innerText ?? "").trim().length : -1;
    }, SEL.editor);
  } catch { return -1; }
}

// Chat-sized attachment checks. On 2026-10-08 a thread whose upload was
// still running when the prompt went out got a rope chain back for a Cuban
// link chain: ChatGPT drew from the text alone. So: wait for the preview in
// the composer, send only via an enabled Send button, then confirm the sent
// message carries the photo. Anything else fails the image instead of
// returning a wrong product.
// Attachment thumbnails only: a broader composer selector also matches the
// app-icon buttons that sit in the composer.
const COMPOSER_IMG_SEL = "[data-composer-attachments] img";
// The sent photo sits in the outer turn wrapper, as an "User attachment" tile.
const USER_TURN_OUTER_SEL = "[data-message-author-role='user'], [data-chatgpt-search-unit-key$=':user']";
const ENABLED_SEND_SEL = [
  "button[data-testid='send-button']:not([disabled])",
  "button[aria-label='Send prompt']:not([disabled])",
  "button[aria-label='Send message']:not([disabled])",
  "button[aria-label='Send']:not([disabled])",
].join(", ");

// The file input is not always in the page: on 2026-10-08 a second tab had
// none until the composer's "+" menu was opened. Prefer the image input.
async function findFileInput(pg, timeoutMs = 30_000) {
  const sel = `input[type='file'][accept*='image'], ${SEL.fileInput}`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let input = await pg.$(sel);
    if (!input) {
      const plus = await pg.$("button[aria-label='Add files and more'], button[data-composer-navigation-target='add-context']");
      if (plus) {
        await plus.click({ force: true }).catch(() => {});
        input = await pg.waitForSelector(sel, { state: "attached", timeout: 5_000 }).catch(() => null);
        await pg.keyboard.press("Escape").catch(() => {});
      }
    }
    if (input) return input;
    await sleep(1500);
  }
  throw new Error(`ChatGPT file input not found after ${timeoutMs / 1000}s (also tried the + menu)`);
}

// Attach files and wait for their previews. setInputFiles can land on an
// input the page has just replaced (seen 2026-10-08: no preview, input
// still empty), so look the input up again and retry, but only while no
// preview has appeared, so the photo is never attached twice.
async function attachFiles(pg, files) {
  const count = Array.isArray(files) ? files.length : 1;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const input = await findFileInput(pg);
    await input.setInputFiles(files);
    try {
      await waitForAttachmentPreview(pg, count, attempt < 3 ? 15_000 : 45_000);
      return;
    } catch (e) {
      const shown = await pg.evaluate((sel) => document.querySelectorAll(sel).length, COMPOSER_IMG_SEL).catch(() => 0);
      if (shown > 0 || attempt === 3) throw e;
      console.log(`[chatgpt-worker] no preview after attach attempt ${attempt}, retrying`);
      await sleep(2000);
    }
  }
}

async function waitForAttachmentPreview(pg, count, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const n = await pg.evaluate((sel) => document.querySelectorAll(sel).length, COMPOSER_IMG_SEL).catch(() => 0);
    if (n >= count) return;
    await sleep(1000);
  }
  // Keep evidence: a screenshot (overwritten each time) and the file inputs.
  await pg.screenshot({ path: "logs/chatgpt-attach-fail.png" }).catch(() => {});
  const inputs = await pg.evaluate(() => [...document.querySelectorAll("input[type='file']")].map((e) => `${e.getAttribute("aria-label")}|${e.accept}|files=${e.files?.length}`)).catch(() => []);
  console.log(`[chatgpt-worker] attach failed; file inputs: ${JSON.stringify(inputs)}; screenshot logs/chatgpt-attach-fail.png`);
  throw new Error(`product photo did not attach in ChatGPT (no preview after ${timeoutMs / 1000}s)`);
}

async function lastUserTurnHasImage(pg, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const has = await pg.evaluate((sel) => {
      const turns = document.querySelectorAll(sel);
      const last = turns[turns.length - 1];
      return !!(last && last.querySelector("img, [aria-label='User attachment']"));
    }, USER_TURN_OUTER_SEL).catch(() => false);
    if (has) return true;
    await sleep(1000);
  }
  await pg.screenshot({ path: "logs/chatgpt-sent-no-photo.png" }).catch(() => {});
  const dump = await pg.evaluate((sel) => {
    const turns = document.querySelectorAll(sel);
    const last = turns[turns.length - 1];
    return `${turns.length} user turns; last: ${last ? last.outerHTML.slice(0, 600) : "none"}`;
  }, USER_TURN_OUTER_SEL).catch(() => "");
  console.log(`[chatgpt-worker] sent message shows no photo; ${dump}; screenshot logs/chatgpt-sent-no-photo.png`);
  return false;
}

async function lastAssistantText(pg) {
  try {
    return await pg.evaluate((sel) => {
      const turns = document.querySelectorAll(sel);
      const last = turns[turns.length - 1];
      return last ? last.innerText.trim() : "";
    }, ASSISTANT_TURN_SEL);
  } catch { return ""; }
}

// True while ChatGPT is still producing a response (stop button visible).
async function isStreaming(pg) {
  try {
    return await pg.evaluate(() =>
      !!document.querySelector("button[data-testid='stop-button'], button[aria-label*='Stop' i]")
    );
  } catch { return false; }
}

// Minimum gap between prompt submissions across all tabs — rapid-fire submits
// are what trip the account throttle in the first place.
const SUBMIT_GAP_MS = Number(process.env.SUBMIT_GAP_MS || 15_000);
let _lastSubmitAt = 0;
async function paceSubmit() {
  const wait = _lastSubmitAt + SUBMIT_GAP_MS - Date.now();
  _lastSubmitAt = Date.now() + Math.max(0, wait);
  if (wait > 0) await sleep(wait);
}

// Simple semaphore: limits concurrent generate() calls to MAX_CONCURRENCY.
let _activeSlots = 0;
const _waitQueue = [];
function acquireSlot() {
  if (_activeSlots < MAX_CONCURRENCY) { _activeSlots++; return Promise.resolve(); }
  return new Promise((res) => _waitQueue.push(res));
}
function releaseSlot() {
  if (_waitQueue.length) { _waitQueue.shift()(); } else { _activeSlots--; }
}

// ChatGPT sometimes shows a "network issue" banner mid-generation and stops
// auto-scrolling; the finished image can then sit below the viewport where
// lazy-loading never fetches it — so the response sniffer never sees it.
// Keep the conversation pinned to the bottom while waiting.
async function scrollConversationToBottom(pg) {
  try {
    await pg.evaluate((sel) => {
      const turns = document.querySelectorAll(sel);
      const last = turns[turns.length - 1];
      if (last) last.scrollIntoView({ block: "end" });
      const scroller = document.querySelector("main [class*='overflow-y-auto']");
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
      window.scrollTo(0, document.body.scrollHeight);
    }, `${ASSISTANT_TURN_SEL}, main article`);
  } catch {}
}

// Dismiss any blocking modal/overlay that intercepts pointer events.
// Covers the "storage limit downgrade" dialog and similar ChatGPT pop-ups.
async function dismissModals(pg) {
  // Always nuke storage-limit modal via JS — don't gate on detection first.
  // The overlay div intercepts ALL pointer events; removing it from DOM is the
  // only reliable fix since btn.click({ force }) can't pierce the z-50 overlay.
  try {
    const removed = await pg.evaluate(() => {
      const targets = document.querySelectorAll(
        "#modal-library-storage-limit-downgrade, " +
        "[data-testid='modal-library-storage-limit-downgrade'], " +
        ".fixed.inset-0.z-50"
      );
      targets.forEach((el) => el.remove());
      return targets.length;
    });
    if (removed > 0) {
      console.log(`[chatgpt-worker] removed ${removed} blocking modal element(s)`);
      await sleep(300);
    }
  } catch {}
  // Also try Escape for any other dialog
  try { await pg.keyboard.press("Escape"); } catch {}
}

let ctx = null;
let page = null; // first tab; parked on about:blank once login is checked
// Login state for /health, set at boot and by every composer wait. The idle
// chatgpt.com tab kept one renderer at ~80% CPU on this 1-vCPU box (animated
// home-page promo, 2026-10-22), so the tab is no longer left on chatgpt.com.
let loggedIn = false;
let _browserInitPromise = null; // guards against parallel ensureBrowser() races
const seenImageKeys = new Set(); // skip image URLs already captured in prior generations

// oaiusercontent uses signed URLs — same file gets new signing tokens each fetch.
// Strip query params so file-XXXX path is the stable key.
function urlKey(url) {
  try { const u = new URL(url); return u.origin + u.pathname; } catch { return url; }
}

async function ensureBrowser() {
  if (ctx) return;
  // Singleton promise — parallel calls wait on the same init instead of racing
  if (!_browserInitPromise) {
    _browserInitPromise = (async () => {
      if (!existsSync(PROFILE)) {
        throw new Error(`profile dir '${PROFILE}' missing — run scripts/chatgpt-login.mjs first`);
      }
      // Drop the HTTP cache from earlier runs (it held copies of every image
      // ChatGPT showed: 72MB on 2026-10-08).
      for (const dir of ["Default/Cache", "Default/Code Cache"]) {
        try { rmSync(`${PROFILE}/${dir}`, { recursive: true, force: true }); } catch {}
      }
      console.log("[chatgpt-worker] launching browser…");
      ctx = await chromium.launchPersistentContext(PROFILE, {
        headless: false,
        viewport: { width: 1280, height: 900 },
        // --disk-cache-size=1: product photos and generated images must not
        // pile up on the server (owner, 2026-10-08). Login lives in cookies,
        // not in this cache.
        args: ["--disable-blink-features=AutomationControlled", "--no-sandbox", "--hide-crash-restore-bubble", "--disk-cache-size=1"],
      });
      page = ctx.pages()[0] || (await ctx.newPage());
      await page.goto(URL, { waitUntil: "domcontentloaded" });
      await sleep(2000);
      await recoverIfBroken(page).catch(() => {});
      loggedIn = !!(await page.waitForSelector(SEL.editor, { timeout: 75_000 }).catch(() => null));
      // Park the tab. To log in over noVNC, open chatgpt.com in this tab.
      await page.goto("about:blank").catch(() => {});
      console.log(`[chatgpt-worker] browser ready (loggedIn: ${loggedIn})`);
    })();
  }
  await _browserInitPromise;
}

async function isLoggedIn() {
  return loggedIn;
}

// Detect and recover from "Content failed to load / Try again" error state.
// Uses locator-based text matching which works reliably in Playwright.
async function recoverIfBroken(pg) {
  // Check for "Try again" button via locator (works where page.$(':text()') does not)
  const tryAgainBtn = pg.locator('button', { hasText: /try again/i }).first();
  const isBroken = await tryAgainBtn.isVisible({ timeout: 2000 }).catch(() => false);
  if (!isBroken) return;
  console.log("[chatgpt-worker] page broken (Content failed to load) — recovering…");
  try {
    await tryAgainBtn.click({ force: true, timeout: 5000 });
    await sleep(4000);
    console.log("[chatgpt-worker] clicked Try again");
    return;
  } catch {}
  // Hard reload fallback
  console.log("[chatgpt-worker] hard reloading page…");
  await pg.reload({ waitUntil: "domcontentloaded" });
  await sleep(4000);
}

// Navigate to ChatGPT and wait for composer, retrying up to maxRetries times.
async function gotoAndWaitForComposer(pg, retries = 3) {
  for (let i = 0; i < retries; i++) {
    // The 2026-10-08 chatgpt.com takes ~30s to swap its placeholder input for
    // the real composer on this 1-vCPU box; the old 20s wait reloaded the
    // page mid-load, which restarted it, so all 3 tries failed.
    await pg.goto(URL, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await sleep(2000);
    await recoverIfBroken(pg);
    const found = await pg.waitForSelector(SEL.editor, { timeout: 75_000 }).catch(() => null);
    if (found) { loggedIn = true; return; }
    console.log(`[chatgpt-worker] composer not found, retry ${i + 1}/${retries}…`);
  }
  loggedIn = false;
  throw new Error(`ChatGPT composer never appeared after ${retries} page loads — check login (noVNC) or chatgpt.com selectors`);
}

// Accepts either the multi-image body ({ images: [{ b64, mime }] }, used for
// pair/set products — all attached to one ChatGPT message) or the legacy
// single-image body ({ imageB64, mime }).
function normalizeSources({ imageB64, mime, images }) {
  const sources = Array.isArray(images) && images.length
    ? images
    : imageB64 ? [{ b64: imageB64, mime }] : [];
  return sources.filter((s) => s && s.b64);
}

function extFor(mime) {
  return (mime || "image/png").includes("png") ? "png" : (mime || "").includes("webp") ? "webp" : "jpg";
}

// Run a single img2img generation in its own fresh tab, serialized by semaphore.
async function generate(body) {
  const sources = normalizeSources(body);
  if (!body.prompt || !sources.length) throw new Error("prompt and image(s) required");
  await acquireSlot();
  console.log(`[chatgpt-worker] slot acquired (active: ${_activeSlots}/${MAX_CONCURRENCY})`);
  try {
    return await _generate({ prompt: body.prompt, sources });
  } finally {
    releaseSlot();
    console.log(`[chatgpt-worker] slot released (active: ${_activeSlots}/${MAX_CONCURRENCY})`);
  }
}

// Retry wrapper. Two failure kinds are safe to retry in a fresh tab because no
// image was ever generated: a pre-submit hang (prompt never reached ChatGPT)
// and a rate-limit rejection (ChatGPT refused the request). Rate limits get a
// cool-down sleep first — the slot is intentionally held during the sleep so
// the account gets breathing room. Other post-submit failures are NOT retried
// (would double-generate).
const GEN_ATTEMPTS = Number(process.env.GEN_ATTEMPTS || 3);
const RATE_LIMIT_BACKOFF_MS = Number(process.env.RATE_LIMIT_BACKOFF_MS || 120_000);
async function _generate(opts) {
  await ensureBrowser();
  let lastErr;
  for (let attempt = 1; attempt <= GEN_ATTEMPTS; attempt++) {
    try {
      return await _generateOnce(opts);
    } catch (e) {
      lastErr = e;
      if (e.preSubmitHang && attempt < GEN_ATTEMPTS) {
        console.log(`[chatgpt-worker] pre-submit hang (attempt ${attempt}/${GEN_ATTEMPTS}) — retrying in a fresh tab`);
        continue;
      }
      if (e.rateLimited && attempt < GEN_ATTEMPTS) {
        console.log(`[chatgpt-worker] rate limited (attempt ${attempt}/${GEN_ATTEMPTS}) — cooling down ${RATE_LIMIT_BACKOFF_MS / 1000}s before retry`);
        await sleep(RATE_LIMIT_BACKOFF_MS);
        continue;
      }
      throw e;
    }
  }
  throw lastErr;
}

async function _generateOnce({ prompt, sources }) {
  // Each generation gets its own tab — no serialization needed.
  const pg = await ctx.newPage();
  console.log("[chatgpt-worker] opened new tab for generation");

  const sourceLens = new Set(sources.map((s) => Buffer.from(s.b64, "base64").length));
  const captured = [];
  const onResponse = async (resp) => {
    try {
      const req = resp.request();
      if (req.method() !== "GET") return;
      const ct = resp.headers()["content-type"] || "";
      if (!ct.startsWith("image/")) return;
      const buf = await resp.body();
      if (buf.length < 30_000) return;
      if (sourceLens.has(buf.length)) return;
      const url = req.url();
      if (seenImageKeys.has(urlKey(url))) return;
      captured.push({ buf, at: Date.now(), url });
      console.log("[chatgpt-worker] captured image", buf.length, "bytes", url.slice(0, 80));
    } catch {}
  };
  pg.on("response", onResponse);

  const tabId = Math.random().toString(36).slice(2, 6);
  // Hard watchdog: individual Playwright calls (evaluate, keyboard.press, …) have
  // no timeout and can hang forever on a wedged page, which would hold the
  // semaphore slot and deadlock every future generation. Force-closing the tab
  // makes any pending Playwright call reject, unwinding through the finally.
  const HARD_TIMEOUT_MS = GEN_TIMEOUT + 120_000;
  const watchdog = setTimeout(() => {
    console.log(`[chatgpt-worker][${tabId}] watchdog: exceeded ${HARD_TIMEOUT_MS}ms — force-closing tab`);
    pg.close().catch(() => {});
  }, HARD_TIMEOUT_MS);
  // Pre-submit watchdog: navigation + attach + paste normally take ~15s. Seen in
  // the wild (2026-07-08): a call in gotoAndWaitForComposer hung well past its own
  // timeout. Since nothing has been submitted yet, close the tab early and let
  // _generate retry in a fresh one instead of burning the full hard timeout.
  const PRE_SUBMIT_TIMEOUT_MS = Number(process.env.PRE_SUBMIT_TIMEOUT_MS || 180_000);
  let submittedToChatGPT = false;
  let preSubmitHang = false;
  const preSubmitWatchdog = setTimeout(() => {
    if (submittedToChatGPT) return;
    preSubmitHang = true;
    console.log(`[chatgpt-worker][${tabId}] pre-submit watchdog: no submission after ${PRE_SUBMIT_TIMEOUT_MS}ms — force-closing tab`);
    pg.close().catch(() => {});
  }, PRE_SUBMIT_TIMEOUT_MS);
  try {
    console.log(`[chatgpt-worker][${tabId}] step 1/5 — navigating to ChatGPT`);
    await gotoAndWaitForComposer(pg);
    await dismissModals(pg);

    console.log(`[chatgpt-worker][${tabId}] step 2/5 — attaching ${sources.length} product photo(s)`);
    await attachFiles(pg, sources.map((s, i) => ({
      name: `source-${i + 1}.${extFor(s.mime)}`,
      mimeType: s.mime || "image/png",
      buffer: Buffer.from(s.b64, "base64"),
    })));
    await sleep(1500);
    await dismissModals(pg);

    console.log(`[chatgpt-worker][${tabId}] step 3/5 — pasting prompt`);
    const editor = await pg.waitForSelector(SEL.editor, { timeout: 30_000 });
    await editor.click({ force: true }).catch(() => {});
    await editor.evaluate((el) => el.focus());
    await pg.keyboard.insertText(prompt);
    await sleep(500);
    await dismissModals(pg);

    console.log(`[chatgpt-worker][${tabId}] step 4/5 — submitting`);
    await paceSubmit();
    const submittedAt = Date.now();
    // Send stays disabled while the photo uploads; never fall back to Enter,
    // which can send the prompt without it.
    const sendBtn = await pg.waitForSelector(ENABLED_SEND_SEL, { timeout: 60_000 }).catch(() => null);
    if (!sendBtn) throw new Error("ChatGPT Send button never became enabled (photo upload stuck?)");
    submittedToChatGPT = true; // set before click — a click that lands must never be retried
    await sendBtn.click({ force: true });
    console.log(`[chatgpt-worker][${tabId}] send button clicked`);
    if (!(await lastUserTurnHasImage(pg))) throw new Error("sent message has no product photo — not using a result drawn from text alone");
    clearTimeout(preSubmitWatchdog);
    console.log(`[chatgpt-worker][${tabId}] step 5/5 — waiting for generated image`);

    // 4) wait for generated image
    const MIN_WAIT_MS = 20_000;
    const deadline = submittedAt + GEN_TIMEOUT;
    let pick = null;
    while (Date.now() < deadline) {
      const fresh = captured.filter((c) => c.at > submittedAt + MIN_WAIT_MS);
      if (fresh.length) {
        await sleep(2500);
        const after = captured.filter((c) => c.at > submittedAt + MIN_WAIT_MS);
        pick = after.sort((a, b) => b.buf.length - a.buf.length)[0] || fresh[fresh.length - 1];
        break;
      }
      const limited = await detectRateLimit(pg);
      if (limited) {
        console.log(`[chatgpt-worker][${tabId}] rate limited by ChatGPT: "${limited}"`);
        const err = new Error(`ChatGPT rate limit ("${limited}")`);
        err.rateLimited = true;
        throw err;
      }
      await scrollConversationToBottom(pg);
      await sleep(1500);
    }
    if (!pick) throw new Error(`timed out after ${GEN_TIMEOUT}ms waiting for image`);
    seenImageKeys.add(urlKey(pick.url));
    console.log(`[chatgpt-worker][${tabId}] done — image ${pick.buf.length} bytes`);
    return pick.buf.toString("base64");
  } catch (e) {
    if (preSubmitHang) e.preSubmitHang = true;
    throw e;
  } finally {
    clearTimeout(watchdog);
    clearTimeout(preSubmitWatchdog);
    pg.off("response", onResponse);
    await pg.close().catch(() => {});
    console.log(`[chatgpt-worker][${tabId}] tab closed`);
  }
}

// ---- Thread mode: single ChatGPT tab, multi-turn, for zyvor.fashion ----
// Each thread holds a live Playwright tab open across multiple /thread/generate calls.
const activeThreads = new Map(); // threadId -> { pg, onResponse, captured, turnCount, lastSubmitAt, imageB64, mime }

let _threadSeq = 0;
function newThreadId() { return `t${Date.now()}-${++_threadSeq}`; }

// POST /thread/start { imageB64, mime } → { threadId }
// A thread holds the single browser slot (MAX_CONCURRENCY, shared with
// /generate) from start to close. Before 2026-10-08 threads skipped the slot:
// a 9-image run plus a few per-image Retry clicks opened 5 ChatGPT tabs at
// once on this 2GB box, memory ran out and every tab timed out.
async function startThread({ imageB64, mime }) {
  await acquireSlot();
  try {
    return await openThread({ imageB64, mime });
  } catch (e) {
    releaseSlot();
    throw e;
  }
}

async function openThread({ imageB64, mime }) {
  await ensureBrowser();
  const pg = await ctx.newPage();
  const captured = [];
  // Image sizes that are never a generated result: the source photo, and
  // ChatGPT's own copy of the upload, which it re-fetches on later turns
  // (seen 2026-10-08 as a repeating "captured image 555885 bytes").
  const ignoreLens = new Set([Buffer.from(imageB64, "base64").length]);
  const onResponse = async (resp) => {
    try {
      const req = resp.request();
      if (req.method() !== "GET") return;
      const ct = resp.headers()["content-type"] || "";
      if (!ct.startsWith("image/")) return;
      const buf = await resp.body();
      if (buf.length < 30_000) return;
      if (ignoreLens.has(buf.length)) return;
      const url = req.url();
      if (seenImageKeys.has(urlKey(url))) return;
      captured.push({ buf, at: Date.now(), url });
      console.log(`[chatgpt-thread] captured image ${buf.length} bytes`);
    } catch {}
  };
  pg.on("response", onResponse);

  await gotoAndWaitForComposer(pg);
  await dismissModals(pg);

  const threadId = newThreadId();
  activeThreads.set(threadId, { pg, onResponse, captured, ignoreLens, turnCount: 0, lastSubmitAt: 0, lastActivity: Date.now(), busy: false, imageB64, mime });
  console.log(`[chatgpt-thread] thread ${threadId} started`);
  return threadId;
}

// POST /thread/generate { threadId, prompt } → { b64 }
async function generateInThread({ threadId, prompt }) {
  const thread = activeThreads.get(threadId);
  if (!thread) throw new Error(`thread ${threadId} not found`);
  thread.busy = true;
  try {
    return await threadTurn(thread, threadId, prompt);
  } finally {
    thread.busy = false;
    thread.lastActivity = Date.now();
  }
}

async function threadTurn(thread, threadId, prompt) {
  const { pg, captured, imageB64, mime } = thread;
  await dismissModals(pg);

  // First turn: attach image (flag, not turnCount — turnCount only increments
  // on success, and a failed turn 0 must not re-attach a second copy)
  if (!thread.attached) {
    await attachFiles(pg, [{ name: `source.${extFor(mime)}`, mimeType: mime || "image/png", buffer: Buffer.from(imageB64, "base64") }]);
    await sleep(1500);
    await dismissModals(pg);
    // Whatever loaded during the upload is the photo itself, not a result.
    for (const c of captured.splice(0)) thread.ignoreLens.add(c.buf.length);
    thread.attached = true;
    console.log(`[chatgpt-thread][${threadId}] image attached`);
  }

  // Type prompt — clear any stale text left by a previously failed submit first,
  // otherwise prompts compound in the composer across retries.
  const editor = await pg.waitForSelector(SEL.editor, { timeout: 30_000 });
  await editor.click({ force: true }).catch(() => {});
  await editor.evaluate((el) => el.focus());
  if (thread.everTyped) {
    await pg.keyboard.press("Control+A").catch(() => {});
    await pg.keyboard.press("Delete").catch(() => {});
  }
  await pg.keyboard.insertText(prompt);
  thread.everTyped = true;
  await sleep(500);
  await dismissModals(pg);

  // Submit — and VERIFY the message actually appeared in the conversation.
  // A force-click on the send button can silently no-op (overlay, re-render),
  // leaving the text stuck in the composer while we wait 5 min for nothing.
  const enabledSendSel = [
    "button[data-testid='send-button']:not([disabled])",
    "button[aria-label='Send prompt']:not([disabled])",
    "button[aria-label='Send message']:not([disabled])",
    "button[aria-label='Send']:not([disabled])",
  ].join(", ");
  const userTurnsBefore = await countUserTurns(pg);
  await paceSubmit();
  const submittedAt = Date.now();
  thread.lastSubmitAt = submittedAt;
  let posted = false;
  // The message that carries the photo waits for Send to enable (upload
  // done) and never falls back to Enter (see waitForAttachmentPreview).
  const photoTurn = !thread.photoSent;
  if (photoTurn && !(await pg.waitForSelector(ENABLED_SEND_SEL, { timeout: 60_000 }).catch(() => null))) {
    throw new Error(`thread ${threadId}: ChatGPT Send button never became enabled (photo upload stuck?)`);
  }
  for (let attempt = 1; attempt <= 3 && !posted; attempt++) {
    try {
      const sendBtn = await pg.waitForSelector(enabledSendSel, { timeout: 10_000 });
      await sendBtn.click({ force: true });
    } catch {
      if (!photoTurn) {
        await editor.evaluate((el) => el.focus()).catch(() => {});
        await pg.keyboard.press("Enter").catch(() => {});
      }
    }
    // Posted when the composer is empty again (ChatGPT clears it on send),
    // or a new user turn appears. The turn count alone stopped rising from
    // turn 4 of a 9-image run on 2026-10-08 (older turns get unmounted in a
    // long chat): images kept generating while every check said "did not
    // post", so those images were reported as failures.
    const verifyDeadline = Date.now() + 15_000;
    while (Date.now() < verifyDeadline && !posted) {
      const left = await composerTextLength(pg);
      const now = await countUserTurns(pg);
      if (left === 0 || now < 0 || userTurnsBefore < 0 || now > userTurnsBefore) posted = true;
      else await sleep(1000);
    }
    if (!posted) {
      console.log(`[chatgpt-thread][${threadId}] turn ${thread.turnCount} submit attempt ${attempt} did not post, retrying`);
      await dismissModals(pg);
    }
  }
  if (!posted) throw new Error(`thread ${threadId} turn ${thread.turnCount}: prompt never posted to the conversation after 3 submit attempts`);
  if (photoTurn) {
    if (!(await lastUserTurnHasImage(pg))) throw new Error(`thread ${threadId}: sent message has no product photo — not using a result drawn from text alone`);
    thread.photoSent = true;
  }
  console.log(`[chatgpt-thread][${threadId}] turn ${thread.turnCount} submitted (posted verified)`);

  // Wait for new image. If ChatGPT finishes its reply WITHOUT an image
  // (limit notice, refusal, clarifying question), fail fast with that text
  // instead of burning the full GEN_TIMEOUT.
  const MIN_WAIT_MS = 20_000;
  const NO_IMAGE_GRACE_MS = 45_000;
  const deadline = submittedAt + GEN_TIMEOUT;
  let pick = null;
  let idleSince = null;
  while (Date.now() < deadline) {
    const fresh = captured.filter((c) => c.at > submittedAt + MIN_WAIT_MS);
    if (fresh.length) {
      await sleep(2500);
      const after = captured.filter((c) => c.at > submittedAt + MIN_WAIT_MS);
      pick = after.sort((a, b) => b.buf.length - a.buf.length)[0] || fresh[fresh.length - 1];
      break;
    }
    const limited = await detectRateLimit(pg);
    if (limited) {
      const err = new Error(`thread ${threadId} turn ${thread.turnCount}: ChatGPT rate limit ("${limited}")`);
      err.rateLimited = true;
      throw err;
    }
    if (Date.now() > submittedAt + MIN_WAIT_MS && !(await isStreaming(pg))) {
      if (!idleSince) idleSince = Date.now();
      else if (Date.now() - idleSince > NO_IMAGE_GRACE_MS) {
        const reply = await lastAssistantText(pg);
        throw new Error(`thread ${threadId} turn ${thread.turnCount}: ChatGPT finished replying without an image${reply ? ` — "${reply.slice(0, 300)}"` : ""}`);
      }
    } else {
      idleSince = null;
    }
    await scrollConversationToBottom(pg);
    await sleep(1500);
  }
  if (!pick) throw new Error(`thread ${threadId} turn ${thread.turnCount}: timed out waiting for image`);
  seenImageKeys.add(urlKey(pick.url));
  thread.ignoreLens.add(pick.buf.length); // a re-fetch of this result is not the next result

  // Wait for ChatGPT to finish so composer is ready for next turn
  // (the 2026-10-08 layout shows no send button on an empty composer, so
  // wait for the stop button to go instead of for send to come back).
  const readyBy = Date.now() + 60_000;
  while (Date.now() < readyBy && (await isStreaming(pg))) await sleep(1000);
  await sleep(1000);

  thread.turnCount++;
  console.log(`[chatgpt-thread][${threadId}] turn ${thread.turnCount} done — ${pick.buf.length} bytes`);
  return pick.buf.toString("base64");
}

// POST /thread/close { threadId }
async function closeThread({ threadId }) {
  const thread = activeThreads.get(threadId);
  if (!thread) return;
  activeThreads.delete(threadId);
  thread.pg.off("response", thread.onResponse);
  await thread.pg.close().catch(() => {});
  releaseSlot();
  console.log(`[chatgpt-thread] thread ${threadId} closed`);
}

// A thread whose caller vanished (dashboard restart, dropped stream) would
// hold the browser slot forever. Close any thread idle for 10 minutes.
const THREAD_IDLE_MS = 10 * 60_000;
setInterval(() => {
  for (const [id, t] of activeThreads) {
    if (!t.busy && Date.now() - t.lastActivity > THREAD_IDLE_MS) {
      console.log(`[chatgpt-thread] thread ${id} idle ${Math.round((Date.now() - t.lastActivity) / 60_000)} min — closing`);
      closeThread({ threadId: id }).catch(() => {});
    }
  }
}, 60_000).unref();

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// Run a long job while streaming heartbeat newlines to the client. The
// dashboard's fetch (Node/undici) kills any request that gets no response
// headers within 300s — routine for generations queued behind the single
// semaphore slot. So: send headers immediately, tick "\n" while working, end
// with the JSON payload (JSON.parse tolerates the leading newlines). Errors go
// in-band as { error } since the 200 status is already committed.
async function respondWithHeartbeat(res, job) {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.write("\n");
  const heartbeat = setInterval(() => { try { res.write("\n"); } catch {} }, 15_000);
  res.on("close", () => clearInterval(heartbeat));
  try {
    const obj = await job();
    res.end(JSON.stringify(obj));
  } catch (err) {
    console.error("[chatgpt-worker]", new Date().toISOString(), err.message);
    res.end(JSON.stringify({ error: err.message }));
  } finally {
    clearInterval(heartbeat);
  }
}

const server = http.createServer(async (req, res) => {
  const json = (code, obj) => {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(obj));
  };
  try {
    if (req.method === "GET" && req.url === "/health") {
      return json(200, { ok: true, loggedIn: await isLoggedIn().catch(() => false) });
    }
    if (req.method === "POST" && req.url === "/generate") {
      const body = JSON.parse((await readBody(req)) || "{}");
      return respondWithHeartbeat(res, async () => ({ b64: await generate(body) }));
    }
    if (req.method === "POST" && req.url === "/thread/start") {
      const body = JSON.parse((await readBody(req)) || "{}");
      // May wait for the browser slot behind a running thread.
      return respondWithHeartbeat(res, async () => ({ threadId: await startThread(body) }));
    }
    if (req.method === "POST" && req.url === "/thread/generate") {
      const body = JSON.parse((await readBody(req)) || "{}");
      return respondWithHeartbeat(res, async () => ({ b64: await generateInThread(body) }));
    }
    if (req.method === "POST" && req.url === "/thread/close") {
      const body = JSON.parse((await readBody(req)) || "{}");
      await closeThread(body);
      return json(200, { ok: true });
    }
    return json(404, { error: "not found" });
  } catch (err) {
    console.error("[chatgpt-worker]", new Date().toISOString(), err.message);
    return json(500, { error: err.message });
  }
});

server.listen(PORT, BIND, () => {
  console.log(`[chatgpt-worker] listening on http://${BIND}:${PORT} (profile: ${PROFILE})`);
  ensureBrowser()
    .then(() => console.log("[chatgpt-worker] browser ready"))
    .catch((e) => console.error("[chatgpt-worker] browser launch failed:", e.message));
});

process.on("SIGTERM", async () => { await ctx?.close().catch(() => {}); process.exit(0); });
process.on("SIGINT", async () => { await ctx?.close().catch(() => {}); process.exit(0); });
