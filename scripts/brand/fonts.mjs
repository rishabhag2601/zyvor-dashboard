// Downloads a Google Fonts TTF (OFL) into the OS temp folder and caches it
// there, so the brand scripts never need a committed font file.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import opentype from "opentype.js";

export async function loadGoogleFont(family, weight) {
  const dir = join(tmpdir(), "shipmantra-brand-fonts");
  const file = join(dir, `${family.replace(/\s+/g, "")}-${weight}.ttf`);
  if (!existsSync(file)) {
    await mkdir(dir, { recursive: true });
    // Without a browser user agent the CSS API answers with TTF URLs.
    const css = await (await fetch(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(family)}:wght@${weight}`)).text();
    const url = css.match(/url\((https:[^)]+\.ttf)\)/)?.[1];
    if (!url) throw new Error(`No TTF URL for ${family} ${weight} in the Google Fonts CSS`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Font download failed: HTTP ${res.status} for ${url}`);
    await writeFile(file, Buffer.from(await res.arrayBuffer()));
  }
  const buf = await readFile(file);
  return opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

// Lays out `text` with kerning plus extra tracking (in em) and returns the
// outline as one opentype Path, starting at x with the baseline at y.
export function textPath(font, text, x, y, size, trackingEm = 0) {
  const path = new opentype.Path();
  const scale = size / font.unitsPerEm;
  const glyphs = font.stringToGlyphs(text);
  let pen = x;
  glyphs.forEach((g, i) => {
    path.extend(g.getPath(pen, y, size));
    pen += g.advanceWidth * scale + trackingEm * size;
    if (i < glyphs.length - 1) pen += font.getKerningValue(g, glyphs[i + 1]) * scale;
  });
  return { path, end: pen - trackingEm * size };
}
