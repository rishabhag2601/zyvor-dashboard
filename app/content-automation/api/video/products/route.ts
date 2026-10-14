import { NextRequest, NextResponse } from "next/server";
import { getAdminContext } from "@/lib/shopify";
import { zyvorOnly } from "@/lib/videoGen/route";

export const runtime = "nodejs";

// Zyvor Shopify products with their images, for the video product picker.
export async function GET(req: NextRequest) {
  const g = await zyvorOnly();
  if ("error" in g) return g.error;
  const ctx = await getAdminContext("zyvor");
  if (!ctx) return NextResponse.json({ error: "Zyvor Shopify credentials missing or rejected." }, { status: 502 });
  const q = (req.nextUrl.searchParams.get("q") ?? "").trim().replace(/["\\]/g, "");
  const query = `query($q: String) {
    products(first: 30, query: $q, sortKey: UPDATED_AT, reverse: true) {
      nodes { id title productType status images(first: 6) { nodes { url altText } } }
    }
  }`;
  const res = await fetch(`https://${ctx.domain}/admin/api/2024-01/graphql.json`, {
    method: "POST",
    headers: { "X-Shopify-Access-Token": ctx.token, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables: { q: q || "status:active" } }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.data) {
    return NextResponse.json({ error: `Shopify: ${data?.errors ? JSON.stringify(data.errors) : `HTTP ${res.status}`}` }, { status: 502 });
  }
  type Node = { id: string; title: string; productType: string; status: string; images: { nodes: { url: string; altText: string | null }[] } };
  const products = (data.data.products.nodes as Node[])
    .filter((p) => p.images.nodes.length)
    .map((p) => ({ id: p.id, title: p.title, productType: p.productType, status: p.status, images: p.images.nodes.map((i) => i.url) }));
  return NextResponse.json({ products });
}
