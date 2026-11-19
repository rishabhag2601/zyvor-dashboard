// Rasterises the ShipMantra SVGs in public/brand into every PNG/ICO the app
// and its share previews need. The SVGs stay the source of truth: run
// `npm run brand:export`, which rebuilds them first.
import { readFile, writeFile, copyFile } from "node:fs/promises";
import sharp from "sharp";
import pngToIco from "png-to-ico";
import { loadGoogleFont, textPath } from "./fonts.mjs";

const BRAND = new URL("../../public/brand/", import.meta.url);
const APP = new URL("../../app/", import.meta.url);
const INK = "#17191D";

const svgBuf = (name) => readFile(new URL(name, BRAND));
const png = (input, opts) => sharp(input, { density: opts.density ?? 1200 });

async function square(name, size, { flatten = false } = {}) {
  let img = png(await svgBuf(name), {}).resize(size, size);
  if (flatten) img = img.flatten({ background: INK });
  return img.png().toBuffer();
}

async function byHeight(name, height) {
  return png(await svgBuf(name), {}).resize({ height }).png().toBuffer();
}

async function ogImage() {
  const inter = await loadGoogleFont("Inter", 500);
  const W = 1200, H = 630;
  // Stacked dark lockup, centred in the upper half.
  const stacked = (await svgBuf("shipmantra-logo-stacked-dark.svg")).toString();
  const [, , vbW, vbH] = stacked.match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number);
  const lockH = 210, lockW = (vbW / vbH) * lockH;
  const lockSvg = stacked.replace("<svg ", `<svg x="${(W - lockW) / 2}" y="70" width="${lockW}" height="${lockH}" `);
  // Tagline in Inter 500 32px, as outlines so no installed font is needed.
  const tag = "Your D2C operations, run by AI agents";
  const probe = textPath(inter, tag, 0, 0, 32);
  const tagW = probe.end;
  const t = textPath(inter, tag, (W - tagW) / 2, 440, 32);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<rect width="${W}" height="${H}" fill="${INK}"/>
${lockSvg}
<rect x="${(W - 120) / 2}" y="${70 + lockH + 50}" width="120" height="3" rx="1.5" fill="#C4953F"/>
<path d="${t.path.toPathData(2)}" fill="#C9CCD2"/>
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function main() {
  const out = {};
  // Favicons: the heavier small icon reads better at 16-48px.
  const ico = await pngToIco(await Promise.all([16, 32, 48].map((s) => square("shipmantra-app-icon-small.svg", s))));
  await writeFile(new URL("favicon.ico", APP), ico); out["app/favicon.ico"] = "16/32/48";
  await copyFile(new URL("shipmantra-app-icon-small.svg", BRAND), new URL("icon.svg", APP)); out["app/icon.svg"] = "vector";
  await writeFile(new URL("apple-icon.png", APP), await square("shipmantra-app-icon.svg", 180, { flatten: true })); out["app/apple-icon.png"] = "180";

  for (const s of [192, 512]) { await writeFile(new URL(`icon-${s}.png`, BRAND), await square("shipmantra-app-icon.svg", s)); out[`icon-${s}.png`] = s; }
  await writeFile(new URL("icon-maskable-512.png", BRAND), await square("shipmantra-app-icon-maskable.svg", 512)); out["icon-maskable-512.png"] = 512;
  for (const [suffix, h] of [["@1x", 40], ["@2x", 80], ["@3x", 120]]) { await writeFile(new URL(`shipmantra-logo${suffix}.png`, BRAND), await byHeight("shipmantra-logo.svg", h)); out[`shipmantra-logo${suffix}.png`] = h; }
  await writeFile(new URL("shipmantra-logo-dark@2x.png", BRAND), await byHeight("shipmantra-logo-dark.svg", 80)); out["shipmantra-logo-dark@2x.png"] = 80;
  await writeFile(new URL("social-avatar-800.png", BRAND), await square("shipmantra-app-icon.svg", 800, { flatten: true })); out["social-avatar-800.png"] = 800;

  const og = await ogImage();
  await writeFile(new URL("opengraph-image.png", APP), og);
  await writeFile(new URL("og-image.png", BRAND), og); out["opengraph-image.png + og-image.png"] = "1200x630";
  console.table(out);
}

main().catch((e) => { console.error(e); process.exit(1); });
