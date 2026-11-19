import { NextRequest } from "next/server";
import { adminRoute } from "@/lib/adminRoute";
import { setAssignmentMode } from "@/lib/platformAdmin";

// { mode: "round_robin" | "manual" }
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  return adminRoute({ adminOnly: true }, async (user) => {
    await setAssignmentMode(user, String(body.mode ?? ""));
    return { ok: true };
  });
}
