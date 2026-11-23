import { NextRequest, NextResponse } from "next/server";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { connectShopifyToken, IntegrationError } from "@/lib/integrations";

// Connect Shopify with a pasted Admin API token (store admins only).
export async function POST(req: NextRequest) {
  const user = await getZyvorSessionUser();
  if (!user || user.role !== "admin") return NextResponse.json({ error: "Only a store admin can connect Shopify" }, { status: 403 });
  const { token, shopDomain } = await req.json().catch(() => ({}));
  try {
    return NextResponse.json({ ok: true, ...(await connectShopifyToken(user.brand, String(token ?? ""), `client:${user.email}`, typeof shopDomain === "string" ? shopDomain : undefined)) });
  } catch (err) {
    if (err instanceof IntegrationError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}
