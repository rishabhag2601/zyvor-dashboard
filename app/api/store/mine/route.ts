import { NextRequest, NextResponse } from "next/server";
import { listStores } from "@/lib/storeRegistry";
import { verifyZyvorSessionToken, sessionCookieName, isLegacyAuthBrand } from "@/lib/zyvorAuth";

// Store picker data. A browser holding a signup store's session sees only the
// stores it has a session for (never other clients' stores). Otherwise the
// picker shows the three original stores, as before.
export async function GET(req: NextRequest) {
  const stores = await listStores();
  const withSession: typeof stores = [];
  let hasSignupSession = false;
  for (const s of stores) {
    if (s.id === "shukham") continue;
    const token = req.cookies.get(sessionCookieName(s.id))?.value;
    if (token && (await verifyZyvorSessionToken(token, s.id))) {
      withSession.push(s);
      if (!isLegacyAuthBrand(s.id)) hasSignupSession = true;
    }
  }
  const list = hasSignupSession ? withSession : stores.filter((s) => s.id === "zyvor" || s.id === "towish" || s.id === "shukham");
  return NextResponse.json({
    stores: list.map((s) => ({ id: s.id, name: s.name, domain: s.domain, tagline: s.tagline, color: s.color, initial: s.initial, logo: s.logo ?? null, status: s.status })),
  });
}
