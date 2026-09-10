import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { isStoreId } from "@/lib/stores";

const SCOPES = "read_orders,read_customers,read_analytics,read_products";

export async function GET(req: NextRequest) {
  const storeParam = req.nextUrl.searchParams.get("store") ?? "towish";
  const brand = isStoreId(storeParam) ? storeParam : "towish";
  const p = brand.toUpperCase();
  const legacy = brand === "towish";

  const clientId =
    process.env[`${p}_SHOPIFY_CLIENT_ID`] ||
    (legacy ? process.env.SHOPIFY_CLIENT_ID : "") ||
    "";
  const shop =
    process.env[`${p}_SHOPIFY_STORE`] ||
    (legacy ? process.env.SHOPIFY_STORE_DOMAIN : "") ||
    "";
  const redirectUri = process.env.SHOPIFY_REDIRECT_URI!;

  if (!clientId || !shop) {
    return NextResponse.json({ error: `Shopify not configured for ${brand}` }, { status: 500 });
  }

  // Encode brand in state so callback knows which store completed OAuth.
  const state = `${brand}:${crypto.randomBytes(12).toString("hex")}`;
  const authUrl =
    `https://${shop}/admin/oauth/authorize` +
    `?client_id=${clientId}` +
    `&scope=${encodeURIComponent(SCOPES)}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&state=${encodeURIComponent(state)}`;

  const res = NextResponse.redirect(authUrl);
  res.cookies.set("shopify_oauth_state", state, { httpOnly: true, maxAge: 600 });
  return res;
}
