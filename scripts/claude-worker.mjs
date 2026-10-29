#!/usr/bin/env node
// Long-running browser worker. Holds ONE logged-in Chrome (Playwright) pointed at
// claude.ai under a virtual display (Xvfb), and exposes a tiny localhost HTTP API
// the dashboard chat route calls. Does chat exactly as a human does in the UI:
// open a new chat, paste the (already fully-assembled) prompt, submit, scrape the
// reply. Structurally mirrors scripts/chatgpt-worker.mjs's non-thread generate()
// path — new tab per call, no persistent thread state (the caller already
// resends full conversation context in the prompt each time, same as the old
// Anthropic-API-based chat did).
//
// No API key. Uses your claude.ai subscription via the persisted browser session.
//
// !! SELECTORS ARE BEST-GUESS, NOT LIVE-VERIFIED !! Same caveat as
// chatgpt-worker.mjs: claude.ai's DOM was not inspected live while writing this
// (no browser access in this environment) — expect to tune SEL_* on first run.
//
// Start (after `scripts/xvfb-up.sh` and a one-time `claude-login.mjs`):
//   DISPLAY=:99 node scripts/claude-worker.mjs
// Or, matching how chatgpt-worker actually runs in this repo (PM2 + xvfb-run,
// no separate Xvfb service needed):
//   pm2 start bash --name claude-worker -- -c "xvfb-run -a node scripts/claude-worker.mjs"
//
// HTTP API (bind 127.0.0.1 only):
//   GET  /health        -> { ok, loggedIn }
//   POST /chat           body { prompt } -> { text }
//
// Env:
//   PORT (default 8089), CLAUDE_PROFILE_DIR (default .claude-profile),
//   CLAUDE_URL, CHAT_TIMEOUT_MS (default 180000), and SEL_* selector overrides.

import { chromium } from "playwright";
import http from "node:http";
import { existsSync } from "node:fs";

const PORT = Number(process.env.PORT || 8089);
const BIND = process.env.BIND || "127.0.0.1";
const PROFILE = process.env.CLAUDE_PROFILE_DIR || ".claude-profile";
const URL = process.env.CLAUDE_URL || "https://claude.ai/new";
const CHAT_TIMEOUT = Number(process.env.CHAT_TIMEOUT_MS || 180_000);
const MAX_CONCURRENCY = Number(process.env.MAX_CONCURRENCY || 1);

// !! Best-guess, not live-verified — override via env if claude.ai's DOM differs. !!
const SEL = {
  editor: process.env.SEL_EDITOR || "div.ProseMirror[contenteditable='true'], div[contenteditable='true']",
  send: process.env.SEL_SEND || "button[aria-label*='Send' i]:not([disabled])",
  stop: process.env.SEL_STOP || "button[aria-label*='Stop' i]",
  // Claude's own chat turns don't have a single stable stable selector across
  // versions — cast a wide net for "assistant message" containers.
  assistantTurn: process.env.SEL_ASSISTANT_TURN || "[data-testid='chat-message'], .font-claude-message, [data-is-streaming]",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// claude.ai's own usage-limit messaging (Pro/Max plans still have a rate cap).
// Same purpose as chatgpt-worker.mjs's RATE_LIMIT_RE — detected from the last
// assistant turn's text so the user's own prompt can't false-match.
const RATE_LIMIT_RE = /you('ve| have) (?:reached|hit) your (?:usage )?limit|message limit reached|try again (?:later|in \d)|upgrade to (?:continue|send more)|rate limit/i;

async function lastAssistantText(pg) {
  try {
    return await pg.evaluate((sel) => {
      const turns = document.querySelectorAll(sel);
      const last = turns[turns.length - 1];
      if (!last) return "";
      // The turn container also holds a screen-reader label ("Claude
      // responded: …") and a timestamp ("just now"). Read a copy without them.
      const copy = last.cloneNode(true);
      copy.querySelectorAll(".sr-only, time, [class*='timestamp' i]").forEach((el) => el.remove());
      // innerText needs layout, so measure the copy off-screen.
      copy.style.cssText = "position:absolute;left:-99999px;top:0;width:800px";
      document.body.appendChild(copy);
      const text = copy.innerText;
      copy.remove();
      return text;
    }, SEL.assistantTurn).then(cleanReply);
  } catch { return ""; }
}

// Fallback for the same UI text when claude.ai renders it without the
// classes removed above (seen 2026-10-29: "Claude responded: PONG\n\nPONG\n\njust now").
function cleanReply(text) {
  // Invisible format characters from the page survive String.trim() (seen as
  // "PONG\n\n\n\n\n\n" after the label was removed), so drop them first.
  let t = text.replace(/\p{Cf}/gu, "").replace(/\p{Zs}/gu, " ");
  t = t.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n");
  t = t.replace(/^\s*Claude responded:\s*/i, "");
  t = t.replace(/\n\s*(?:just now|\d+\s+(?:seconds?|minutes?|hours?)\s+ago)\s*$/i, "");
  // Strip any leftover invisible or control characters at both ends.
  t = t.replace(/^[\s\p{C}\p{Z}]+|[\s\p{C}\p{Z}]+$/gu, "");
  // The label repeats the reply, so a doubled first paragraph is one reply.
  const parts = t.split(/\n\s*\n/);
  if (parts.length === 2 && parts[0].trim() === parts[1].trim()) t = parts[0].trim();
  if (/[\s\p{C}\p{Z}]$/u.test(t)) {
    console.log("[claude-worker] reply still ends in invisible characters:", [...t.slice(-8)].map((c) => c.codePointAt(0).toString(16)).join(" "));
  }
  return t;
}

async function countAssistantTurns(pg) {
  try {
    return await pg.evaluate((sel) => document.querySelectorAll(sel).length, SEL.assistantTurn);
  } catch { return -1; }
}

async function isStreaming(pg) {
  try {
    return await pg.evaluate((sel) => !!document.querySelector(sel), SEL.stop);
  } catch { return false; }
}

let ctx = null;
let page = null; // first tab; parked on about:blank once login is checked
// Login state for /health, set at boot and by every composer wait. An idle
// claude.ai tab would keep a renderer busy on this 1-vCPU box (the ChatGPT
// worker's idle tab sat at ~80% CPU), so the first tab is parked instead.
let loggedIn = false;
let _browserInitPromise = null;

async function ensureBrowser() {
  if (ctx) return;
  if (!_browserInitPromise) {
    _browserInitPromise = (async () => {
      // A missing profile is created empty: log in over noVNC (open claude.ai
      // in the parked tab), as with the ChatGPT worker.
      if (!existsSync(PROFILE)) console.log(`[claude-worker] profile '${PROFILE}' missing — starting logged out`);
      console.log("[claude-worker] launching browser…");
      ctx = await chromium.launchPersistentContext(PROFILE, {
        headless: false,
        viewport: { width: 1280, height: 900 },
        args: ["--disable-blink-features=AutomationControlled", "--no-sandbox", "--hide-crash-restore-bubble"],
      });
      page = ctx.pages()[0] || (await ctx.newPage());
      await page.goto(URL, { waitUntil: "domcontentloaded" }).catch(() => {});
      loggedIn = !!(await page.waitForSelector(SEL.editor, { timeout: 75_000 }).catch(() => null));
      // Park the tab. To log in over noVNC, open claude.ai in this tab.
      await page.goto("about:blank").catch(() => {});
      console.log(`[claude-worker] browser ready (loggedIn: ${loggedIn})`);
    })();
  }
  await _browserInitPromise;
}

async function isLoggedIn() {
  return loggedIn;
}

async function gotoAndWaitForComposer(pg, retries = 3) {
  for (let i = 0; i < retries; i++) {
    await pg.goto(URL, { waitUntil: "domcontentloaded" });
    await sleep(2000);
    const found = await pg.waitForSelector(SEL.editor, { timeout: 20_000 }).catch(() => null);
    if (found) { loggedIn = true; return; }
    console.log(`[claude-worker] composer not found, retry ${i + 1}/${retries}…`);
  }
  loggedIn = false;
  throw new Error("not logged into claude.ai (composer never appeared) — run claude-login.mjs, or SEL_EDITOR needs updating");
}

// Simple semaphore, same shape as chatgpt-worker.mjs.
let _activeSlots = 0;
const _waitQueue = [];
function acquireSlot() {
  if (_activeSlots < MAX_CONCURRENCY) { _activeSlots++; return Promise.resolve(); }
  return new Promise((res) => _waitQueue.push(res));
}
function releaseSlot() {
  if (_waitQueue.length) { _waitQueue.shift()(); } else { _activeSlots--; }
}

const SUBMIT_GAP_MS = Number(process.env.SUBMIT_GAP_MS || 5_000);
let _lastSubmitAt = 0;
async function paceSubmit() {
  const wait = _lastSubmitAt + SUBMIT_GAP_MS - Date.now();
  _lastSubmitAt = Date.now() + Math.max(0, wait);
  if (wait > 0) await sleep(wait);
}

async function chat(prompt) {
  if (!prompt || !prompt.trim()) throw new Error("prompt required");
  await acquireSlot();
  console.log(`[claude-worker] slot acquired (active: ${_activeSlots}/${MAX_CONCURRENCY})`);
  try {
    return await _chatOnce(prompt);
  } finally {
    releaseSlot();
    console.log(`[claude-worker] slot released (active: ${_activeSlots}/${MAX_CONCURRENCY})`);
  }
}

async function _chatOnce(prompt) {
  await ensureBrowser();
  const pg = await ctx.newPage();
  const tabId = Math.random().toString(36).slice(2, 6);
  console.log(`[claude-worker][${tabId}] opened new tab`);

  const HARD_TIMEOUT_MS = CHAT_TIMEOUT + 60_000;
  const watchdog = setTimeout(() => {
    console.log(`[claude-worker][${tabId}] watchdog: exceeded ${HARD_TIMEOUT_MS}ms — force-closing tab`);
    pg.close().catch(() => {});
  }, HARD_TIMEOUT_MS);

  try {
    console.log(`[claude-worker][${tabId}] step 1/4 — navigating to claude.ai`);
    await gotoAndWaitForComposer(pg);

    console.log(`[claude-worker][${tabId}] step 2/4 — pasting prompt (${prompt.length} chars)`);
    const editor = await pg.waitForSelector(SEL.editor, { timeout: 30_000 });
    await editor.click({ force: true }).catch(() => {});
    await editor.evaluate((el) => el.focus());
    await pg.keyboard.insertText(prompt);
    await sleep(500);

    console.log(`[claude-worker][${tabId}] step 3/4 — submitting`);
    await paceSubmit();
    const submittedAt = Date.now();
    let submitted = false;
    try {
      const sendBtn = await pg.waitForSelector(SEL.send, { timeout: 10_000 });
      await sendBtn.click({ force: true });
      submitted = true;
    } catch {}
    if (!submitted) {
      console.log(`[claude-worker][${tabId}] send button not found — pressing Enter`);
      await pg.keyboard.press("Enter");
    }

    console.log(`[claude-worker][${tabId}] step 4/4 — waiting for reply`);
    const turnsBefore = await countAssistantTurns(pg);
    const MIN_WAIT_MS = 2_000;
    const IDLE_STABLE_MS = 2_500; // reply text unchanged this long => done
    const deadline = submittedAt + CHAT_TIMEOUT;
    let lastText = "";
    let stableSince = null;
    let sawNewTurn = false;
    while (Date.now() < deadline) {
      await sleep(1200);
      const turnsNow = await countAssistantTurns(pg);
      if (turnsNow > turnsBefore) sawNewTurn = true;
      if (!sawNewTurn) continue;
      if (Date.now() - submittedAt < MIN_WAIT_MS) continue;

      const streaming = await isStreaming(pg);
      const text = await lastAssistantText(pg);
      if (!streaming && text && text === lastText) {
        if (!stableSince) stableSince = Date.now();
        else if (Date.now() - stableSince > IDLE_STABLE_MS) break;
      } else {
        stableSince = null;
      }
      lastText = text;

      const limited = lastText.match(RATE_LIMIT_RE);
      if (limited) {
        const err = new Error(`claude.ai rate/usage limit ("${limited[0]}")`);
        err.rateLimited = true;
        throw err;
      }
    }
    if (!lastText) throw new Error(`timed out after ${CHAT_TIMEOUT}ms waiting for reply`);
    console.log(`[claude-worker][${tabId}] done — ${lastText.length} chars`);
    return lastText;
  } finally {
    clearTimeout(watchdog);
    await pg.close().catch(() => {});
    console.log(`[claude-worker][${tabId}] tab closed`);
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// Same heartbeat pattern as chatgpt-worker.mjs — long-running chat() calls
// exceed default fetch timeouts otherwise.
async function respondWithHeartbeat(res, job) {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.write("\n");
  const heartbeat = setInterval(() => { try { res.write("\n"); } catch {} }, 15_000);
  res.on("close", () => clearInterval(heartbeat));
  try {
    const obj = await job();
    res.end(JSON.stringify(obj));
  } catch (err) {
    console.error("[claude-worker]", new Date().toISOString(), err.message);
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
    if (req.method === "POST" && req.url === "/chat") {
      const body = JSON.parse((await readBody(req)) || "{}");
      return respondWithHeartbeat(res, async () => ({ text: await chat(body.prompt) }));
    }
    return json(404, { error: "not found" });
  } catch (err) {
    console.error("[claude-worker]", new Date().toISOString(), err.message);
    return json(500, { error: err.message });
  }
});

server.listen(PORT, BIND, () => {
  console.log(`[claude-worker] listening on http://${BIND}:${PORT} (profile: ${PROFILE})`);
  ensureBrowser()
    .catch((e) => console.error("[claude-worker] browser launch failed:", e.message));
});

process.on("SIGTERM", async () => { await ctx?.close().catch(() => {}); process.exit(0); });
process.on("SIGINT", async () => { await ctx?.close().catch(() => {}); process.exit(0); });
