// Renders one Video Studio reel. Spawned by lib/videoStudio/render.ts as its
// own process, so the bundler and Chrome never sit in the dashboard's memory.
//
//   node render.mjs <props.json> <assetsDir> <out.mp4>
//
// The webpack bundle is cached in .bundle/ and rebuilt when src/ changes.
// Clip and music files from <assetsDir> are copied into the bundle's public
// folder for this render only. Prints JSON lines: {"progress":0.42} and, at
// the end, {"done":true} or {"error":"..."} (exit code 1).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import { ensureBrowser, renderMedia, selectComposition } from "@remotion/renderer";

const here = path.dirname(fileURLToPath(import.meta.url));
const BUNDLE = path.join(here, ".bundle");
const say = (o) => process.stdout.write(JSON.stringify(o) + "\n");

function newestMtime(dir) {
  let t = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    t = Math.max(t, e.isDirectory() ? newestMtime(p) : fs.statSync(p).mtimeMs);
  }
  return t;
}

async function getBundle() {
  const stamp = path.join(BUNDLE, ".src-mtime");
  const srcTime = String(Math.max(newestMtime(path.join(here, "src")), newestMtime(path.join(here, "public"))));
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8") === srcTime) return BUNDLE;
  fs.rmSync(BUNDLE, { recursive: true, force: true });
  await bundle({ entryPoint: path.join(here, "src/index.ts"), outDir: BUNDLE, enableCaching: false });
  fs.writeFileSync(stamp, srcTime);
  return BUNDLE;
}

const [propsPath, assetsDir, outPath] = process.argv.slice(2);
const runDir = `r-${process.pid}-${Date.now()}`;
let publicRun;
try {
  const props = JSON.parse(fs.readFileSync(propsPath, "utf8"));
  await ensureBrowser();
  const serveUrl = await getBundle();
  publicRun = path.join(serveUrl, "public", runDir);
  fs.mkdirSync(publicRun, { recursive: true });
  for (const f of fs.readdirSync(assetsDir)) fs.copyFileSync(path.join(assetsDir, f), path.join(publicRun, f));
  // Point every file name at this render's folder.
  props.scenes = props.scenes.map((s) => ({ ...s, clip: `${runDir}/${s.clip}` }));
  if (props.music) props.music = { ...props.music, file: `${runDir}/${props.music.file}` };

  const composition = await selectComposition({ serveUrl, id: "Reel", inputProps: props });
  let last = -1;
  await renderMedia({
    composition,
    serveUrl,
    codec: "h264",
    crf: 20,
    outputLocation: outPath,
    inputProps: props,
    concurrency: 1,
    onProgress: ({ progress }) => {
      const p = Math.floor(progress * 100);
      if (p !== last) { last = p; say({ progress: p / 100 }); }
    },
  });
  say({ done: true });
} catch (e) {
  say({ error: e instanceof Error ? e.message : String(e) });
  process.exitCode = 1;
} finally {
  if (publicRun) fs.rmSync(publicRun, { recursive: true, force: true });
}
