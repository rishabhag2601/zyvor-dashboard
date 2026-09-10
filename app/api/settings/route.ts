import { NextRequest, NextResponse } from "next/server";
import { mainDb as db } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";

// Account-wide credentials — never brand-prefixed (read by lib/shopify's towish
// OAuth-bypass path, status route).
const GLOBAL_KEYS = new Set([
  "shopify_access_token",
]);

// Per-brand credentials where Towish keeps the legacy un-prefixed key and every
// other brand gets "{brand}:{key}" — mirrors app/api/shipmozo/client.ts's getCreds().
// meta_access_token used to be treated as one shared-account global, but Zyvor's
// Meta ads run under a separate Business Manager with its own token — brand-scope it
// like everything else, Towish keeps the legacy bare key.
const LEGACY_TOWISH_KEYS = new Set(["shipmozo_public_key", "shipmozo_private_key", "meta_access_token"]);

// Internal Setting rows that must never be exposed or overwritten via this API.
function isInternalKey(key: string): boolean {
  return key.startsWith("meta_advisor_cache_");
}

// Per-store settings live as "{brand}:{key}". Towish falls back to the legacy
// un-prefixed keys (all pre-multistore values were Towish's).
export async function GET() {
  const brand = await getActiveBrand();
  const settings = await db.setting.findMany();
  const obj: Record<string, string> = {};
  const prefix = `${brand}:`;

  if (brand === "towish") {
    for (const s of settings) {
      if (isInternalKey(s.key) || s.key.includes(":")) continue;
      obj[s.key] = s.value; // legacy base values
    }
  }
  for (const s of settings) {
    if (s.key.startsWith(prefix)) obj[s.key.slice(prefix.length)] = s.value;
  }
  return NextResponse.json(obj);
}

export async function PUT(req: NextRequest) {
  const brand = await getActiveBrand();
  const body: Record<string, string> = await req.json();
  const upserts = Object.entries(body)
    .filter(([key]) => !isInternalKey(key) && !key.includes(":"))
    .map(([rawKey, value]) => {
      const key = GLOBAL_KEYS.has(rawKey) || (LEGACY_TOWISH_KEYS.has(rawKey) && brand === "towish")
        ? rawKey
        : `${brand}:${rawKey}`;
      return db.setting.upsert({
        where: { key },
        update: { value: String(value) },
        create: { key, value: String(value) },
      });
    });
  await Promise.all(upserts);
  return NextResponse.json({ ok: true });
}
