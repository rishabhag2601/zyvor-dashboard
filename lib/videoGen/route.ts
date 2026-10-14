// Shared guard for the Video Generation API routes. Server-only.
import { NextResponse } from "next/server";
import { getActiveBrand } from "../activeStore";
import { getZyvorSessionUser } from "../zyvorSession";

// Video generation is Zyvor only. Returns an error response, or the actor name.
export async function zyvorOnly(): Promise<{ error: NextResponse } | { actor: string }> {
  const brand = await getActiveBrand().catch(() => null);
  if (brand !== "zyvor") return { error: NextResponse.json({ error: "Video generation is Zyvor only." }, { status: 403 }) };
  const user = await getZyvorSessionUser("zyvor");
  return { actor: user ? `user:${user.email}` : "user" };
}
