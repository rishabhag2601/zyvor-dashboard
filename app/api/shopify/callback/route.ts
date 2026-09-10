import { NextRequest, NextResponse } from "next/server";
// Writes brand-prefixed Setting keys only — mainDb, Setting is never brand-routed.
import { mainDb as db } from "@/lib/db";
import { isStoreId } from "@/lib/stores";

export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const cookieState = req.cookies.get("shopify_oauth_state")?.value;

  if (!code || !state || state !== cookieState) {
    return NextResponse.json({ error: "Invalid OAuth state or missing code" }, { status: 400 });
  }

  // Brand was encoded in state as "brand:<randomhex>" by the install route.
  const brandFromState = state.split(":")[0];
  const brand = isStoreId(brandFromState) ? brandFromState : "towish";
  const p = brand.toUpperCase();
  const legacy = brand === "towish";

  const clientId =
    process.env[`${p}_SHOPIFY_CLIENT_ID`] ||
    (legacy ? process.env.SHOPIFY_CLIENT_ID : "") ||
    "";
  const clientSecret =
    process.env[`${p}_SHOPIFY_CLIENT_SECRET`] ||
    (legacy ? process.env.SHOPIFY_CLIENT_SECRET : "") ||
    "";
  const shop =
    process.env[`${p}_SHOPIFY_STORE`] ||
    (legacy ? process.env.SHOPIFY_STORE_DOMAIN : "") ||
    "";

  const tokenRes = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
  });

  const data = (await tokenRes.json()) as { access_token?: string };
  const accessToken = data.access_token;

  if (!accessToken) {
    return NextResponse.json({ error: "Failed to get access token", data }, { status: 500 });
  }

  // Towish uses legacy un-prefixed key for backwards compat; other stores use brand-prefixed key.
  const settingKey = legacy ? "shopify_access_token" : `${brand}:shopify_access_token`;
  await db.setting.upsert({
    where: { key: settingKey },
    update: { value: accessToken },
    create: { key: settingKey, value: accessToken },
  });

  const res = NextResponse.redirect(new URL(`/${brand}/settings`, req.url));
  res.cookies.delete("shopify_oauth_state");
  return res;
}
