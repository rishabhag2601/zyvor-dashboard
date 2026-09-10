import { NextRequest, NextResponse } from "next/server";
import { fetchPairing, type Category } from "@/lib/towishCollections";

// Public, unauthenticated — same store catalog data towish.in itself shows
// anyone. No PII, no order linkage. Still rate-limited since it's
// internet-exposed and triggers Shopify GraphQL calls on a cache miss.
// Standalone sibling of app/api/track/upsell/route.ts (Zyvor's) — own rate
// limit state, own category list (lib/towishCollections.ts).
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

const VALID_CATEGORIES: Category[] = ["ottoman", "chopping_board", "kitchen_decor"];

export async function GET(req: NextRequest) {
  const ip = clientIp(req);
  if (!checkRateLimit(ip)) {
    return NextResponse.json({ error: "Too many requests." }, { status: 429 });
  }

  const purchasedCategories = (req.nextUrl.searchParams.get("categories") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is Category => VALID_CATEGORIES.includes(s as Category));

  const excludeProductIds = (req.nextUrl.searchParams.get("exclude") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s))
    .slice(0, 20);

  const excludeTitles = req.nextUrl.searchParams
    .getAll("title")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 10);

  try {
    const pairing = await fetchPairing(purchasedCategories, excludeProductIds, excludeTitles);
    return NextResponse.json({ pairing });
  } catch {
    return NextResponse.json({ pairing: { title: "Pair It With", products: [] } });
  }
}
