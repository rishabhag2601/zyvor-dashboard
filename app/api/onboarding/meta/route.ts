import { NextRequest, NextResponse } from "next/server";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { connectMeta, IntegrationError } from "@/lib/integrations";

// Connect Meta Ads: access token (ads_read) + ad account id. Store admins only.
export async function POST(req: NextRequest) {
  const user = await getZyvorSessionUser();
  if (!user || user.role !== "admin") return NextResponse.json({ error: "Only a store admin can connect Meta Ads" }, { status: 403 });
  const { token, adAccountId } = await req.json().catch(() => ({}));
  try {
    return NextResponse.json({ ok: true, ...(await connectMeta(user.brand, String(token ?? ""), String(adAccountId ?? ""), `client:${user.email}`)) });
  } catch (err) {
    if (err instanceof IntegrationError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}
