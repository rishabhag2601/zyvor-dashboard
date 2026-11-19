import { NextRequest } from "next/server";
import { adminRoute } from "@/lib/adminRoute";
import { updateTeamMember } from "@/lib/platformAdmin";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  return adminRoute({ adminOnly: true }, async (user) => {
    await updateTeamMember(user, Number(id), body);
    return { ok: true };
  });
}
