import { NextRequest } from "next/server";
import { adminRoute } from "@/lib/adminRoute";
import { setStoreStatus, AdminError } from "@/lib/platformAdmin";

// { action: "go_live" | "pause" | "resume" }
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  return adminRoute({}, async (user) => {
    if (!["go_live", "pause", "resume"].includes(body.action)) throw new AdminError("Unknown action");
    return { ok: true, ...(await setStoreStatus(user, id, body.action, req.headers)) };
  });
}
