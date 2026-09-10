import { NextRequest, NextResponse } from "next/server";
import { fetchPairing, type Category } from "@/lib/shopifyCollections";

// Public, unauthenticated — same store catalog data zyvor.fashion itself
// shows anyone. No PII, no order linkage (category is just a product-type
// string, not tied to any specific order). Still rate-limited since it's
// internet-exposed and triggers Shopify GraphQL calls on a cache miss.
const RATE_LIMIT_WINDOW_MS = 10 * 60_000;
const RATE_LIMIT_MAX = 60;
const ipHits = new Map<string, number[]>();

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const hits = (ipHits.get(ip) ?? []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (hits.length >= RATE_LIMIT_MAX) {
    ipHits.set(ip, hits);
    return false;
  }
  hits.push(now);
  ipHits.set(ip, hits);
  return true;
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, hits] of ipHits) {
    const fresh = hits.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
    if (fresh.length === 0) ipHits.delete(ip);
    else ipHits.set(ip, fresh);
  }
}, RATE_LIMIT_WINDOW_MS).unref?.();

function clientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip") || "unknown";
}

const VALID_CATEGORIES: Category[] = ["ring", "bracelet", "chain_necklace", "pendant"];

export async function GET(req: NextRequest) {
  const ip = clientIp(req);
  if (!checkRateLimit(ip)) {
    return NextResponse.json({ error: "Too many requests." }, { status: 429 });
  }

  // categories = every category found in the just-tracked order (can be
  // more than one) — fetchPairing excludes all of them. exclude = the exact
  // purchased product IDs, so they never show up even in the all-categories
  // fallback.
  const purchasedCategories = (req.nextUrl.searchParams.get("categories") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is Category => VALID_CATEGORIES.includes(s as Category));

  const excludeProductIds = (req.nextUrl.searchParams.get("exclude") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s))
    .slice(0, 20);

  // Belt-and-suspenders for orders synced before line items carried a
  // productId — matches by exact title so the purchased item still can't
  // reappear even when the ID-based exclusion has nothing to key off.
  const excludeTitles = req.nextUrl.searchParams
    .getAll("title")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 10);

  try {
    const pairing = await fetchPairing(purchasedCategories, excludeProductIds, excludeTitles);
    return NextResponse.json({ pairing });
  } catch {
    // Shopify hiccup — degrade to an empty section rather than a broken page.
    return NextResponse.json({ pairing: { title: "Pair It With", products: [] } });
  }
}
