// Encryption at rest for integration credentials of signup stores (Shopify,
// Meta, courier keys). AES-256-GCM, key PLATFORM_ENCRYPTION_KEY (32 bytes,
// base64 or hex). Stored in the existing Setting rows ("{store}:key", mainDb)
// as "enc:v1:<iv>:<tag>:<ciphertext>" (base64url), so the existing resolvers
// keep one lookup path: they pass the value through revealSetting(), which
// leaves the legacy stores' plain values unchanged. Server-only.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const PREFIX = "enc:v1:";

function key(): Buffer {
  const raw = process.env.PLATFORM_ENCRYPTION_KEY;
  if (!raw) {
    if (process.env.NODE_ENV === "production") throw new Error("PLATFORM_ENCRYPTION_KEY is not set");
    return Buffer.alloc(32, 7); // dev and tests only
  }
  const k = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (k.length !== 32) throw new Error("PLATFORM_ENCRYPTION_KEY must be 32 bytes (64 hex chars or base64)");
  return k;
}

export function sealSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `${PREFIX}${iv.toString("base64url")}:${c.getAuthTag().toString("base64url")}:${ct.toString("base64url")}`;
}

export function isSealed(v: string | null | undefined): boolean {
  return !!v && v.startsWith(PREFIX);
}

// Plain values (legacy stores) pass through. A sealed value that fails to
// open throws: a wrong key must never look like "not configured".
export function revealSetting(v: string | null | undefined): string | null {
  if (v == null) return null;
  if (!v.startsWith(PREFIX)) return v;
  const [iv, tag, ct] = v.slice(PREFIX.length).split(":");
  const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
}
