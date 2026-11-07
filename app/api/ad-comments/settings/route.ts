import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { getAdCommentSettings, setAdCommentSettings } from "@/lib/adComments/settings";

export async function GET() {
  const brand = await getActiveBrand();
  return NextResponse.json(await getAdCommentSettings(brand));
}

export async function PUT(req: NextRequest) {
  const brand = await getActiveBrand();
  const body = await req.json().catch(() => ({}));
  const values: { autoHideSpam?: boolean; autoDeleteAttacks?: boolean } = {};
  if (typeof body.autoHideSpam === "boolean") values.autoHideSpam = body.autoHideSpam;
  if (typeof body.autoDeleteAttacks === "boolean") {
    // Permanent deletes: only an admin may switch them.
    const user = await getZyvorSessionUser();
    if (user?.role !== "admin") return NextResponse.json({ error: "only an admin can change auto-delete" }, { status: 403 });
    values.autoDeleteAttacks = body.autoDeleteAttacks;
  }
  return NextResponse.json(await setAdCommentSettings(brand, values));
}
