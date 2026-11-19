import { adminRoute } from "@/lib/adminRoute";
import { listAdminStores } from "@/lib/platformAdmin";

// Platform admins see every store, a POC only the stores assigned to them.
export async function GET() {
  return adminRoute({}, async (user) => ({ stores: await listAdminStores(user) }));
}
