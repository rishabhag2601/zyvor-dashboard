import { NextRequest } from "next/server";
import { adminRoute } from "@/lib/adminRoute";
import { listTeam, addTeamMember } from "@/lib/platformAdmin";

// Team list is readable by POCs too (reassign menu shows names only to admins).
export async function GET() {
  return adminRoute({}, async () => listTeam());
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  return adminRoute({ adminOnly: true }, async (user) => ({ ok: true, id: await addTeamMember(user, body) }));
}
