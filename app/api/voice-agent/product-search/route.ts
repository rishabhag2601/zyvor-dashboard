import { NextRequest, NextResponse } from "next/server";
import { checkSarvamSecret, unauthorized, checkRateLimit, rateLimited } from "@/lib/voiceAgent/security";
import { searchInStockProducts } from "@/lib/voiceAgent/products";
import { speakRupees } from "@/lib/voiceAgent/format";
import { logVoiceAgentEvent } from "@/lib/voiceAgent/log";

// Tier 2, read-only. See docs/voice-agent-api.md for the full contract.
export async function POST(req: NextRequest) {
  if (!checkSarvamSecret(req)) return unauthorized();
  if (!checkRateLimit("product-search", 60)) return rateLimited();

  const body = await req.json().catch(() => ({}));
  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (!query) {
    return NextResponse.json({ ok: false, error: "query is required" }, { status: 400 });
  }

  const products = await searchInStockProducts(query, 5);

  const responseBody = products.length === 0
    ? { ok: true, results: [], message: `No in-stock products found matching "${query}".` }
    : {
        ok: true,
        results: products.map((p) => ({
          name: p.title,
          price: speakRupees(p.price),
          url: p.url,
        })),
      };

  // responseJson logged verbatim, same reasoning as order-lookup's — see
  // that route's comment.
  void logVoiceAgentEvent({
    endpoint: "product-search", requestJson: body, responseJson: responseBody, resultOk: true,
  });

  return NextResponse.json(responseBody);
}
