import { middleware } from "@/middleware";
import { platformDb } from "@/lib/platformDb";
import { createSteps } from "@/lib/onboarding";
import { getStoreStatus } from "@/lib/storeRegistry";
import { createZyvorSessionToken } from "@/lib/zyvorAuth";
import { createPlatformToken, verifyPlatformToken, PLATFORM_COOKIE } from "@/lib/platformAuth";
import { listAdminStores, patchStore, setStoreStatus, adminStoreDetail, updateTeamMember, AdminError } from "@/lib/platformAdmin";
import { POST as login } from "@/app/api/admin/login/route";
import { POST as reset } from "@/app/api/admin/reset/route";
import { makeStore, req, setCookies, latestMail } from "./helpers";

const REQUIRED = ["verify_email", "connect_shopify", "book_call", "connect_meta", "courier_and_warehouses", "cod_rules", "whatsapp_provider", "invite_team"];

describe("platform console", () => {
  let admin: { id: number; email: string; name: string; role: "platform_admin" };
  let pocA: { id: number; email: string; name: string; role: "poc" };
  let pocB: { id: number; email: string; name: string; role: "poc" };

  beforeAll(async () => {
    process.env.PLATFORM_ADMIN_EMAIL = "boss@platform.test";
    const a = await platformDb.platformUser.upsert({ where: { email: "boss@platform.test" }, create: { email: "boss@platform.test", name: "Boss", role: "platform_admin" }, update: {} });
    const pa = await platformDb.platformUser.create({ data: { email: "a@platform.test", name: "Asha", role: "poc" } });
    const pb = await platformDb.platformUser.create({ data: { email: "b@platform.test", name: "Bilal", role: "poc" } });
    admin = { id: a.id, email: a.email, name: a.name, role: "platform_admin" };
    pocA = { id: pa.id, email: pa.email, name: pa.name, role: "poc" };
    pocB = { id: pb.id, email: pb.email, name: pb.name, role: "poc" };
    await makeStore("console-a", "SETUP", { email: "client@a.test", password: "client-password-1" });
    await makeStore("console-b", "SETUP", { email: "client@b.test", password: "client-password-1" });
    await platformDb.store.update({ where: { id: "console-a" }, data: { pocId: pocA.id, contactEmail: "client@a.test", contactName: "Client A" } });
    await platformDb.store.update({ where: { id: "console-b" }, data: { pocId: pocB.id } });
    await createSteps("console-a");
    await createSteps("console-b");
  });

  it("sets a password by emailed link, then logs in with a platform cookie", async () => {
    let res = await login(req("/api/admin/login", { body: { email: "boss@platform.test", password: "x" } }));
    expect(res.status).toBe(401);
    res = await reset(req("/api/admin/reset", { body: { email: "boss@platform.test" } }));
    expect(res.status).toBe(200);
    const token = latestMail().match(/admin\/reset\?token=([A-Za-z0-9_-]+)/)?.[1];
    expect(token).toBeTruthy();
    expect((await reset(req("/api/admin/reset", { body: { token, password: "short" } }))).status).toBe(400);
    expect((await reset(req("/api/admin/reset", { body: { token, password: "a-long-console-password" } }))).status).toBe(200);
    expect((await reset(req("/api/admin/reset", { body: { token, password: "a-long-console-password" } }))).status).toBe(400); // one use
    res = await login(req("/api/admin/login", { body: { email: "boss@platform.test", password: "a-long-console-password" } }));
    expect(res.status).toBe(200);
    expect(await verifyPlatformToken(setCookies(res)[PLATFORM_COOKIE])).toBe(admin.id);
  });

  it("keeps platform and store sessions apart", async () => {
    const storeToken = await createZyvorSessionToken(1, "admin", "console-a");
    expect((await middleware(req("/api/admin/stores", { cookies: { "console-a_session": storeToken, active_store: "console-a" } }))).status).toBe(401);
    expect(await verifyPlatformToken(storeToken)).toBe(null);
    const platformToken = await createPlatformToken(admin.id);
    expect((await middleware(req("/api/admin/stores", { cookies: { [PLATFORM_COOKIE]: platformToken } }))).status).toBe(200);
    // A platform cookie alone doesn't open a store.
    const store = await middleware(req("/api/orders", { cookies: { [PLATFORM_COOKIE]: platformToken, active_store: "console-a" } }));
    expect(store.status).toBe(401);
  });

  it("shows a POC only their own stores", async () => {
    const ids = (await listAdminStores(pocA)).map((s) => s.id);
    expect(ids).toContain("console-a");
    expect(ids).not.toContain("console-b");
    await expect(adminStoreDetail(pocA, "console-b")).rejects.toThrow(AdminError);
    await expect(patchStore(pocA, "console-b", { internalNotes: "x" })).rejects.toThrow(AdminError);
    await expect(patchStore(pocA, "console-a", { pocId: pocB.id })).rejects.toThrow(/platform admin/);
    const all = (await listAdminStores(admin)).map((s) => s.id);
    expect(all).toEqual(expect.arrayContaining(["console-a", "console-b", "zyvor", "towish", "shukham"]));
  });

  it("refuses go-live until every required step is done, then goes LIVE and mails the client", async () => {
    await expect(setStoreStatus(pocA, "console-a", "go_live")).rejects.toThrow(/8 steps left/);
    for (const key of REQUIRED.slice(0, -1)) await patchStore(pocA, "console-a", { step: { key, done: true } });
    await expect(setStoreStatus(pocA, "console-a", "go_live")).rejects.toThrow(/1 step left: invite_team/);
    await patchStore(pocA, "console-a", { step: { key: "invite_team", done: true } });
    const r = await setStoreStatus(pocA, "console-a", "go_live");
    expect(r).toEqual({ status: "LIVE", mail: undefined });
    expect(await getStoreStatus("console-a")).toBe("LIVE");
    const row = await platformDb.store.findUnique({ where: { id: "console-a" }, include: { steps: true } });
    expect(row!.liveAt).toBeTruthy();
    expect(row!.steps.find((s) => s.key === "go_live")!.done).toBe(true);
    expect(latestMail()).toMatch(/is live/);
    const log = await platformDb.auditLog.findMany({ where: { storeId: "console-a", action: "store.live" } });
    expect(log[0].actor).toBe("platform:a@platform.test");
  });

  it("pauses and resumes (back to LIVE after go-live, SETUP before)", async () => {
    expect((await setStoreStatus(admin, "console-a", "pause")).status).toBe("PAUSED");
    expect(await getStoreStatus("console-a")).toBe("PAUSED");
    expect((await setStoreStatus(admin, "console-a", "resume")).status).toBe("LIVE");
    expect((await setStoreStatus(admin, "console-b", "pause")).status).toBe("PAUSED");
    expect((await setStoreStatus(admin, "console-b", "resume")).status).toBe("SETUP");
  });

  it("never pauses or re-lives a legacy store", async () => {
    for (const id of ["zyvor", "towish", "shukham"]) {
      await expect(setStoreStatus(admin, id, "pause")).rejects.toThrow(/always live/);
      expect(await getStoreStatus(id)).toBe("LIVE");
    }
  });

  it("keeps at least one active platform admin", async () => {
    await expect(updateTeamMember(admin, admin.id, { status: "disabled" })).rejects.toThrow(/yourself/);
    const other = { ...admin, id: pocA.id };
    await expect(updateTeamMember(other, admin.id, { role: "poc" })).rejects.toThrow(/at least one/);
  });

  it("stores courier keys sealed, never in the store detail", async () => {
    await patchStore(admin, "console-b", { courier: { provider: "shipmozo", publicKey: "pub-key-123456", privateKey: "priv-key-123456" } });
    const detail = JSON.stringify(await adminStoreDetail(admin, "console-b"));
    expect(detail).not.toContain("priv-key-123456");
    const { mainDb } = await import("@/lib/db");
    const row = await mainDb.setting.findUnique({ where: { key: "console-b:shipmozo_private_key" } });
    expect(row!.value.startsWith("enc:v1:")).toBe(true);
    await expect(patchStore(admin, "console-b", { courier: { provider: "delhivery", publicKey: "x".repeat(10), privateKey: "y".repeat(10) } })).rejects.toThrow(/only Shipmozo/);
  });
});
