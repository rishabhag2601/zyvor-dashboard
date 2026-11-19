import { adminRoute } from "@/lib/adminRoute";

export async function GET() {
  return adminRoute({}, async (user) => ({ user }));
}
