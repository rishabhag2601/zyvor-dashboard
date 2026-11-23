import { NextRequest, NextResponse } from "next/server";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { shopifyInstallUrl, IntegrationError } from "@/lib/integrations";
import { appBaseUrl } from "@/lib/mailer";

// Starts the platform Shopify app's OAuth for the signed-in store admin.
export async function GET(req: NextRequest) {
  const user = await getZyvorSessionUser();
  if (!user || user.role !== "admin") return NextResponse.json({ error: "Only a store admin can connect Shopify" }, { status: 403 });
  try {
    const { url, state } = await shopifyInstallUrl(user.brand, `${appBaseUrl(req.headers)}/api/onboarding/shopify/callback`, req.nextUrl.searchParams.get("shop") ?? undefined);
    const res = NextResponse.redirect(url);
    res.cookies.set("platform_shopify_state", state, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", maxAge: 600, path: "/" });
    return res;
  } catch (err) {
    if (err instanceof IntegrationError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}
