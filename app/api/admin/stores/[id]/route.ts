import { NextRequest } from "next/server";
import { adminRoute } from "@/lib/adminRoute";
import { adminStoreDetail, patchStore } from "@/lib/platformAdmin";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return adminRoute({}, (user) => adminStoreDetail(user, id));
}

// { pocId } (admins), { internalNotes }, { step: { key, done } },
// { courier: { provider, publicKey, privateKey } }, { platform }.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  return adminRoute({}, async (user) => {
    await patchStore(user, id, {
      pocId: body.pocId === undefined ? undefined : body.pocId === null ? null : Number(body.pocId),
      internalNotes: typeof body.internalNotes === "string" ? body.internalNotes : undefined,
      step: body.step && typeof body.step.key === "string" ? { key: body.step.key, done: !!body.step.done } : undefined,
      platform: typeof body.platform === "string" ? body.platform : undefined,
      courier: body.courier ? { provider: String(body.courier.provider ?? ""), publicKey: String(body.courier.publicKey ?? ""), privateKey: String(body.courier.privateKey ?? "") } : undefined,
    });
    return { ok: true };
  });
}
