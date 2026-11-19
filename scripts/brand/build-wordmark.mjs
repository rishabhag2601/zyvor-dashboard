// Builds every ShipMantra SVG in public/brand from the master mark geometry,
// with the wordmark set in Archivo ExtraBold and converted to outlines, and
// writes the same outlines to app/components/brand/logoPaths.ts for the
// React component. Run with `npm run brand:export` (which also rasterises).
import { writeFile } from "node:fs/promises";
import { optimize } from "svgo";
import { loadGoogleFont, textPath } from "./fonts.mjs";

const OUT = new URL("../../public/brand/", import.meta.url);
const TS_OUT = new URL("../../app/components/brand/logoPaths.ts", import.meta.url);

export const C = { ink: "#17191D", brass: "#C4953F", brassLight: "#E7C27A", white: "#FFFFFF" };
// Master mark (viewBox 0 0 64 64). Do not redraw.
export const INK_D = "M12 50 V22 L30 40";
export const ARROW_D = "M30 40 L50 20 M37 19 H51 V33";
const STROKE = 7;
// Visible extent of the mark in its own units: path bounds plus half the stroke.
const MARK_BOX = { x: 12 - STROKE / 2, y: 19 - STROKE / 2, w: 51 - 12 + STROKE, h: 50 - 19 + STROKE };

const stroke = (d, color, width = STROKE) =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
const mark = (ink, arrow, width) => stroke(INK_D, ink, width) + stroke(ARROW_D, arrow, width);
const svg = (viewBox, body, label = "ShipMantra") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" role="img" aria-label="${label}">${body}</svg>`;

function clean(src) {
  return optimize(src, {
    multipass: true,
    plugins: [
      // Keep the viewBox and the two coloured paths apart. convertPathData is
      // off: it crashes on the glyph outlines, which are already at 2 decimals.
      { name: "preset-default", params: { overrides: { removeViewBox: false, mergePaths: false, convertPathData: false } } },
    ],
  }).data;
}

const r = (n) => Math.round(n * 100) / 100;

async function main() {
  const archivo = await loadGoogleFont("Archivo", 800);
  const files = {};

  // 1-3. Marks
  files["shipmantra-mark.svg"] = svg("0 0 64 64", mark(C.ink, C.brass));
  files["shipmantra-mark-dark.svg"] = svg("0 0 64 64", mark(C.white, C.brass));
  files["shipmantra-mark-mono-black.svg"] = svg("0 0 64 64", mark(C.ink, C.ink));
  files["shipmantra-mark-mono-white.svg"] = svg("0 0 64 64", mark(C.white, C.white));

  // 4. App icons
  const tile = (scale, width) => `<rect width="64" height="64" rx="15" fill="${C.ink}"/><g transform="translate(32 32) scale(${scale}) translate(-32 -32)">${mark(C.white, C.brass, width)}</g>`;
  files["shipmantra-app-icon.svg"] = svg("0 0 64 64", tile(0.72, STROKE));
  files["shipmantra-app-icon-small.svg"] = svg("0 0 64 64", tile(0.78, 8.5));
  // Maskable: full bleed, mark at 60% so circle masks keep it whole.
  files["shipmantra-app-icon-maskable.svg"] = svg("0 0 64 64", `<rect width="64" height="64" fill="${C.ink}"/><g transform="translate(32 32) scale(0.6) translate(-32 -32)">${mark(C.white, C.brass)}</g>`);

  // 5. Wordmark. Work in mark units: the visible mark is MARK_BOX.h tall.
  const capRatio = archivo.tables.os2.sCapHeight / archivo.unitsPerEm;
  const word = (markH, x, capMidY) => {
    const capH = markH / 1.35;
    const size = capH / capRatio;
    const base = capMidY + capH / 2;
    const ship = textPath(archivo, "Ship", x, base, size, -0.02);
    const mantra = textPath(archivo, "Mantra", ship.end - 0.02 * size, base, size, -0.02);
    const bb = [ship.path.getBoundingBox(), mantra.path.getBoundingBox()];
    return {
      ship: ship.path.toPathData(2), mantra: mantra.path.toPathData(2),
      x1: Math.min(bb[0].x1, bb[1].x1), x2: Math.max(bb[0].x2, bb[1].x2),
      y1: Math.min(bb[0].y1, bb[1].y1), y2: Math.max(bb[0].y2, bb[1].y2),
    };
  };

  // Horizontal lockup: mark at its own position, text gap = 0.35 x mark height.
  const mh = MARK_BOX.h;
  const lw = word(mh, MARK_BOX.x + MARK_BOX.w + 0.35 * mh, MARK_BOX.y + mh / 2);
  const lx1 = MARK_BOX.x, ly1 = Math.min(MARK_BOX.y, lw.y1), lx2 = lw.x2, ly2 = Math.max(MARK_BOX.y + mh, lw.y2);
  const lockVB = `${r(lx1)} ${r(ly1)} ${r(lx2 - lx1)} ${r(ly2 - ly1)}`;
  const lockup = (ink, arrow, shipFill, mantraFill) => svg(lockVB, mark(ink, arrow) + `<path d="${lw.ship}" fill="${shipFill}"/><path d="${lw.mantra}" fill="${mantraFill}"/>`);
  files["shipmantra-logo.svg"] = lockup(C.ink, C.brass, C.ink, C.brass);
  files["shipmantra-logo-dark.svg"] = lockup(C.white, C.brass, C.white, C.brassLight);
  files["shipmantra-logo-mono-black.svg"] = lockup(C.ink, C.ink, C.ink, C.ink);
  files["shipmantra-logo-mono-white.svg"] = lockup(C.white, C.white, C.white, C.white);

  // Stacked lockup: mark above the word, centred. Cap height = mark / 2.2,
  // gap = 0.3 x mark height.
  const capS = mh / 2.2;
  const sw = word(capS * 1.35, 0, 0); // measure at origin, then centre
  const textW = sw.x2 - sw.x1;
  const markCx = MARK_BOX.x + MARK_BOX.w / 2;
  const textTop = MARK_BOX.y + mh + 0.3 * mh;
  const sw2 = word(capS * 1.35, markCx - textW / 2 - sw.x1, textTop + capS / 2);
  const sx1 = Math.min(MARK_BOX.x, sw2.x1), sx2 = Math.max(MARK_BOX.x + MARK_BOX.w, sw2.x2), sy1 = MARK_BOX.y, sy2 = sw2.y2;
  const stackVB = `${r(sx1)} ${r(sy1)} ${r(sx2 - sx1)} ${r(sy2 - sy1)}`;
  const stacked = (ink, shipFill, mantraFill) => svg(stackVB, mark(ink, C.brass) + `<path d="${sw2.ship}" fill="${shipFill}"/><path d="${sw2.mantra}" fill="${mantraFill}"/>`);
  files["shipmantra-logo-stacked.svg"] = stacked(C.ink, C.ink, C.brass);
  files["shipmantra-logo-stacked-dark.svg"] = stacked(C.white, C.white, C.brassLight);

  for (const [name, src] of Object.entries(files)) await writeFile(new URL(name, OUT), clean(src) + "\n");

  // Outlines for the React component, so it renders exactly like the files.
  const ts = `// Generated by scripts/brand/build-wordmark.mjs. Do not edit by hand.
// Archivo ExtraBold outlines for the ShipMantra wordmark (Archivo is OFL).
export const MARK_INK_D = ${JSON.stringify(INK_D)};
export const MARK_ARROW_D = ${JSON.stringify(ARROW_D)};
export const MARK_BOX = ${JSON.stringify(MARK_BOX)};
export const LOCKUP = { viewBox: ${JSON.stringify(lockVB)}, height: ${r(ly2 - ly1)}, ship: ${JSON.stringify(lw.ship)}, mantra: ${JSON.stringify(lw.mantra)} };
export const STACKED = { viewBox: ${JSON.stringify(stackVB)}, height: ${r(sy2 - sy1)}, ship: ${JSON.stringify(sw2.ship)}, mantra: ${JSON.stringify(sw2.mantra)} };
`;
  await writeFile(TS_OUT, ts);
  console.log(`wrote ${Object.keys(files).length} SVGs and logoPaths.ts`);
}

main().catch((e) => { console.error(e); process.exit(1); });
