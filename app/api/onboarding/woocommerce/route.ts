import { NextRequest, NextResponse } from "next/server";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { connectWooCommerce, IntegrationError } from "@/lib/integrations";

// Connect WooCommerce with REST API keys (store admins only).
export async function POST(req: NextRequest) {
  const user = await getZyvorSessionUser();
  if (!user || user.role !== "admin") return NextResponse.json({ error: "Only a store admin can connect WooCommerce" }, { status: 403 });
  const { site, consumerKey, consumerSecret } = await req.json().catch(() => ({}));
  try {
    return NextResponse.json({ ok: true, ...(await connectWooCommerce(user.brand, String(site ?? ""), String(consumerKey ?? ""), String(consumerSecret ?? ""), `client:${user.email}`)) });
  } catch (err) {
    if (err instanceof IntegrationError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}
