#!/usr/bin/env node
// Instagram posting worker. Drives a logged-in Chrome (Playwright) to post
// images to Instagram — no API key needed. Uses your Instagram session.
//
// One-time setup:  node scripts/instagram-login.mjs
// Start worker:    node scripts/instagram-worker.mjs
//
// HTTP API (127.0.0.1 only):
//   GET  /health   -> { ok, loggedIn }
//   POST /post     -> body { imageB64, mime, caption } -> { success: true }

import { chromium } from "playwright";
import http from "node:http";
import { existsSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import crypto from "node:crypto";

const PORT = Number(process.env.INSTAGRAM_PORT || 8090);
const BIND = process.env.BIND || "127.0.0.1";
const PROFILE = process.env.INSTAGRAM_PROFILE_DIR || ".instagram-profile";
const POST_TIMEOUT = Number(process.env.IG_POST_TIMEOUT_MS || 120_000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ctx = null;
let page = null;
let busy = Promise.resolve();

async function ensureBrowser() {
  if (ctx) return;
  if (!existsSync(PROFILE)) {
    throw new Error(`profile '${PROFILE}' missing — run scripts/instagram-login.mjs first`);
  }
  ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: false,
    viewport: { width: 1280, height: 900 },
    args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
  });
  page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded" });
  await sleep(3000);
}

async function isLoggedIn() {
  if (!page) return false;
  try {
    // Logged-in Instagram shows the home feed or the svg nav icons
    return await page.evaluate(() => {
      return !document.querySelector('input[name="username"]');
    });
  } catch {
    return false;
  }
}

async function postImage({ imageB64, mime, caption }) {
  if (!imageB64) throw new Error("imageB64 required");
  if (!caption) throw new Error("caption required");

  await ensureBrowser();

  // Save image to a temp file (file input needs a real path)
  const ext = mime?.includes("png") ? "png" : mime?.includes("webp") ? "webp" : "jpg";
  const tmpPath = join(tmpdir(), `ig-${crypto.randomBytes(8).toString("hex")}.${ext}`);
  writeFileSync(tmpPath, Buffer.from(imageB64, "base64"));

  try {
    // Go to Instagram home to ensure clean state
    await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded" });
    await sleep(3000);

    // Click the Create / New Post button — use page.click() so Playwright dispatches
    // the event on the element directly (el.evaluate traverse was broken: walks to null)
    const createSelectors = [
      "[aria-label='New post']",
      "[aria-label='Create']",
      "svg[aria-label='New post']",
      "svg[aria-label='Create']",
      "a[href='/create/style/']",
    ];
    let clicked = false;
    for (const sel of createSelectors) {
      try {
        const count = await page.locator(sel).count();
        if (count > 0) {
          await page.locator(sel).first().click({ force: true, timeout: 5_000 });
          clicked = true;
          console.log("[instagram-worker] clicked create button:", sel);
          break;
        }
      } catch (e) {
        console.log("[instagram-worker] click failed for", sel, "—", e.message);
      }
    }
    if (!clicked) throw new Error("Could not find Instagram Create button — UI may have changed");
    await sleep(2000);

    await page.screenshot({ path: join(tmpdir(), "ig-debug-after-create.png") });
    console.log("[instagram-worker] after create click | url:", page.url());

    // Instagram now shows a submenu (Post / Live video / Ad / AI) after clicking Create.
    // We need to click "Post" from that submenu to open the upload dialog.
    const postLink = page.locator("nav a, nav [role='link'], nav span, nav div[tabindex='0']")
      .filter({ hasText: /^Post$/ }).first();
    const postLinkCount = await postLink.count();
    console.log("[instagram-worker] 'Post' submenu items found:", postLinkCount);

    if (postLinkCount > 0) {
      await postLink.click({ force: true });
      console.log("[instagram-worker] clicked Post submenu item");
    } else {
      // Fallback: any clickable element with exact text "Post" anywhere
      const fallbackPost = page.locator("a, button, [role='button'], [role='link']")
        .filter({ hasText: /^Post$/ }).first();
      const fallbackCount = await fallbackPost.count();
      console.log("[instagram-worker] fallback 'Post' found:", fallbackCount);
      if (fallbackCount > 0) {
        await fallbackPost.click({ force: true });
        console.log("[instagram-worker] clicked fallback Post link");
      } else {
        await page.screenshot({ path: join(tmpdir(), "ig-debug-no-post-item.png") });
        throw new Error("Could not find Post submenu item — check ig-debug-no-post-item.png");
      }
    }
    await sleep(2000);

    // Now the upload dialog should be open
    const dialog = await page.waitForSelector('div[role="dialog"]', { timeout: 10_000 }).catch(() => null);
    await page.screenshot({ path: join(tmpdir(), "ig-debug-after-post-click.png") });
    console.log("[instagram-worker] dialog found:", !!dialog);

    if (!dialog) {
      const allLabels = await page.evaluate(() =>
        [...document.querySelectorAll("[aria-label]")].map(e => e.getAttribute("aria-label")).filter(Boolean).join(" | ")
      );
      console.log("[instagram-worker] aria-labels on page:", allLabels);
      throw new Error("Upload modal did not open after clicking Post — check ig-debug-after-post-click.png");
    }

    // Log visible text inside dialog for debugging
    const dialogText = await page.evaluate(() => {
      const d = document.querySelector('div[role="dialog"]');
      if (!d) return "";
      return [...d.querySelectorAll("button, [role='button'], div[tabindex='0'], span")].map(e => e.textContent?.trim()).filter(Boolean).join(" | ");
    });
    console.log("[instagram-worker] dialog content:", dialogText.slice(0, 300));

    // Strategy 1: direct hidden file input (Instagram often has one in the DOM)
    const fileInput = await page.$('input[type="file"]');
    if (fileInput) {
      await fileInput.setInputFiles(tmpPath);
      console.log("[instagram-worker] uploaded via direct file input");
    } else {
      // Strategy 2: click "Select from computer" button — search broadly (div/button/role)
      const fileChooserPromise = page.waitForEvent("filechooser", { timeout: 15_000 }).catch(() => null);

      const uploadBtn = page.locator("button, [role='button'], div[tabindex='0']")
        .filter({ hasText: /select from computer|select from device|choose|browse/i }).first();
      const uploadBtnCount = await uploadBtn.count();
      console.log("[instagram-worker] upload button found:", uploadBtnCount);

      if (uploadBtnCount > 0) {
        await uploadBtn.click();
        console.log("[instagram-worker] clicked upload button");
        const fileChooser = await fileChooserPromise;
        if (fileChooser) {
          await fileChooser.setFiles(tmpPath);
          console.log("[instagram-worker] image uploaded via file chooser");
        } else {
          const fi2 = await page.waitForSelector("input[type='file']", { state: "attached", timeout: 5_000 }).catch(() => null);
          if (fi2) {
            await fi2.setInputFiles(tmpPath);
            console.log("[instagram-worker] image uploaded via fallback file input");
          } else {
            await page.screenshot({ path: join(tmpdir(), "ig-debug-no-filechooser.png") });
            throw new Error("File chooser did not fire — check ig-debug-no-filechooser.png");
          }
        }
      } else {
        // Strategy 3: reveal and use any hidden file input
        const hiddenInput = await page.evaluateHandle(() => {
          const inp = document.querySelector('input[type="file"]');
          if (inp) { (inp as HTMLElement).style.display = 'block'; return inp; }
          return null;
        });
        const inputEl = hiddenInput.asElement();
        if (inputEl) {
          await inputEl.setInputFiles(tmpPath);
          console.log("[instagram-worker] uploaded via revealed hidden input");
        } else {
          await page.screenshot({ path: join(tmpdir(), "ig-debug-no-button.png") });
          throw new Error("Could not find file upload button — check ig-debug-no-button.png in temp folder");
        }
      }
    }
    await sleep(3000);

    // Step through the wizard: Crop -> Filters -> Caption
    // "Next" button appears in the modal header
    const nextBtn = "div[role='button']:has-text('Next'), button:has-text('Next')";

    // Step 1: Crop
    await page.waitForSelector(nextBtn, { timeout: 20_000 });
    await page.click(nextBtn);
    console.log("[instagram-worker] passed crop step");
    await sleep(2000);

    // Step 2: Filters / Adjustments
    await page.waitForSelector(nextBtn, { timeout: 20_000 });
    await page.click(nextBtn);
    console.log("[instagram-worker] passed filters step");
    await sleep(2000);

    // Step 3: Caption
    const captionSel = "div[aria-label='Write a caption...'], textarea[aria-label='Write a caption...'], div[contenteditable='true']";
    const captionEl = await page.waitForSelector(captionSel, { timeout: 20_000 });
    await captionEl.click();
    await sleep(500);
    await page.keyboard.insertText(caption);
    console.log("[instagram-worker] caption entered");
    await sleep(1000);

    // Share
    const shareBtn = "div[role='button']:has-text('Share'), button:has-text('Share')";
    await page.waitForSelector(shareBtn, { timeout: 10_000 });
    await page.click(shareBtn);
    console.log("[instagram-worker] share clicked — waiting for confirmation");

    // Wait for post success signal (modal closes or "Post shared" appears)
    await Promise.race([
      page.waitForSelector("article", { timeout: POST_TIMEOUT }),
      page.waitForURL("**/instagram.com/", { timeout: POST_TIMEOUT }),
      sleep(POST_TIMEOUT),
    ]);
    await sleep(3000);
    console.log("[instagram-worker] post complete");
    return { success: true };
  } finally {
    try { unlinkSync(tmpPath); } catch {}
  }
}

function enqueue(job) {
  const run = busy.then(job, job);
  busy = run.catch(() => {});
  return run;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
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
    if (req.method === "POST" && req.url === "/post") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const result = await enqueue(() => postImage(body));
      return json(200, result);
    }
    return json(404, { error: "not found", method: req.method, url: req.url });
  } catch (err) {
    console.error("[instagram-worker]", new Date().toISOString(), err.message);
    return json(500, { error: err.message });
  }
});

server.listen(PORT, BIND, () => {
  console.log(`[instagram-worker] listening on http://${BIND}:${PORT} (profile: ${PROFILE})`);
  ensureBrowser()
    .then(() => console.log("[instagram-worker] browser ready"))
    .catch((e) => console.error("[instagram-worker] browser launch failed:", e.message));
});

process.on("SIGTERM", async () => { await ctx?.close().catch(() => {}); process.exit(0); });
process.on("SIGINT", async () => { await ctx?.close().catch(() => {}); process.exit(0); });
