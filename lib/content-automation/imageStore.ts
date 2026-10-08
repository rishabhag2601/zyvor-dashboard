import { randomUUID } from "crypto";
import fs from "node:fs";
import path from "node:path";

// Disk-backed store (was in-memory): source photos must outlive dashboard
// restarts, or per-image retry fails with "needs the source product photo"
// long before the TTL. Files also keep multi-MB image buffers out of RAM on
// this 2 GB box. Layout: <dir>/<uuid>.<png|jpg|webp>, TTL enforced via mtime.
const DIR = process.env.IMAGE_STORE_DIR || path.join(process.cwd(), ".image-store");
const TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

fs.mkdirSync(DIR, { recursive: true });

const EXT_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};

function extFor(mime: string): string {
  if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
  if (mime.includes("webp")) return "webp";
  return "png";
}

function sweep() {
  const cutoff = Date.now() - TTL_MS;
  try {
    for (const name of fs.readdirSync(DIR)) {
      const p = path.join(DIR, name);
      try {
        if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
      } catch {}
    }
  } catch {}
}

export function putImage(buf: Buffer, mime = "image/png"): string {
  sweep();
  const id = randomUUID();
  fs.writeFileSync(path.join(DIR, `${id}.${extFor(mime)}`), buf);
  return id;
}

function find(id: string): { path: string; mime: string } | null {
  // ids are UUIDs — safe to interpolate, no traversal risk
  for (const [ext, mime] of Object.entries(EXT_TO_MIME)) {
    const p = path.join(DIR, `${id}.${ext}`);
    if (fs.existsSync(p)) {
      if (fs.statSync(p).mtimeMs < Date.now() - TTL_MS) {
        try { fs.unlinkSync(p); } catch {}
        return null;
      }
      return { path: p, mime };
    }
  }
  return null;
}

export function getImage(id: string): Buffer | null {
  const f = find(id);
  return f ? fs.readFileSync(f.path) : null;
}

export function getImageEntry(id: string): { buf: Buffer; mime: string } | null {
  const f = find(id);
  return f ? { buf: fs.readFileSync(f.path), mime: f.mime } : null;
}

// Removes images for good (owner, 2026-10-08: product images must not stay
// on the server once the product is on Shopify). Returns how many files went.
export function deleteImages(ids: string[]): number {
  let removed = 0;
  for (const id of ids) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) continue;
    for (const ext of Object.keys(EXT_TO_MIME)) {
      const p = path.join(DIR, `${id}.${ext}`);
      try { fs.unlinkSync(p); removed++; } catch {}
    }
  }
  return removed;
}
