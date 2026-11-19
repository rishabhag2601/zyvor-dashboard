// Shared wrapper for app/api/admin/* routes: session, role and error mapping.
import { NextResponse } from "next/server";
import { getPlatformUser, type PlatformSessionUser } from "./platformAuth";
import { AdminError } from "./platformAdmin";

export async function adminRoute(
  opts: { adminOnly?: boolean },
  fn: (user: PlatformSessionUser) => Promise<unknown>,
): Promise<NextResponse> {
  const user = await getPlatformUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (opts.adminOnly && user.role !== "platform_admin") return NextResponse.json({ error: "Platform admins only" }, { status: 403 });
  try {
    return NextResponse.json((await fn(user)) ?? { ok: true });
  } catch (err) {
    if (err instanceof AdminError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}
