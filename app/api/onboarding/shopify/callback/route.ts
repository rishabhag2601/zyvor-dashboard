import { NextRequest, NextResponse } from "next/server";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { completeShopifyOAuth, IntegrationError } from "@/lib/integrations";

// Shopify sends the store admin back here after approving the app.
export async function GET(req: NextRequest) {
  const user = await getZyvorSessionUser();
  if (!user || user.role !== "admin") return NextResponse.json({ error: "Log in as the store admin, then connect again" }, { status: 403 });
  try {
    const { storeId, imported } = await completeShopifyOAuth(req.nextUrl.searchParams, req.cookies.get("platform_shopify_state")?.value, user.brand, `client:${user.email}`);
    const res = NextResponse.redirect(new URL(`/${storeId}?shopify=${imported == null ? "import_failed" : "connected"}`, req.url));
    res.cookies.delete("platform_shopify_state");
    return res;
  } catch (err) {
    if (err instanceof IntegrationError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}
