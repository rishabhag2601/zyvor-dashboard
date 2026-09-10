import { NextResponse } from "next/server";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { parseModules, ALL_MODULES } from "@/lib/zyvorAuth";

export async function GET() {
  const user = await getZyvorSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const isAdmin = user.role === "admin";
  const modules = isAdmin ? ALL_MODULES.map((m) => m.key) : parseModules(user.modules);

  return NextResponse.json({
    id: user.id,
    email: user.email,
    role: user.role,
    modules,
  });
}
