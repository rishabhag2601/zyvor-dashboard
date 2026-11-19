import { middleware } from "@/middleware";
import { platformDb } from "@/lib/platformDb";
import { refreshStoreRegistry } from "@/lib/storeRegistry";
import { createZyvorSessionToken } from "@/lib/zyvorAuth";
import { LIVE_ONLY_API_RULES, resolveLiveOnlyRule } from "@/lib/zyvorAccess";
import { assertStoreLive, StoreNotLiveError } from "@/lib/storeStatus";
import { smPost } from "@/app/api/shipmozo/client";
import { cancelShipmentForBrand } from "@/app/api/shipmozo/shipment-cancel";
import { sendTemplate } from "@/lib/whatsapp/send";
import { sendCampaign } from "@/lib/whatsapp/campaign";
import { makeStore, makeLegacyUser, req } from "./helpers";

// One request per live-only rule, with a method the rule covers.
const cases = LIVE_ONLY_API_RULES.map((r) => ({ path: `${r.prefix}`, method: r.methods?.[0] ?? "POST", capability: r.capability }));

async function hit(store: string, path: string, method: string, userId = 1) {
  const token = await createZyvorSessionToken(userId, "admin", store);
  return middleware(req(path, { method, body: method === "GET" ? undefined : {}, cookies: { [`${store}_session`]: token, active_store: store } }));
}

describe("go-live guard", () => {
  beforeAll(async () => {
    await makeStore("setup-guard", "SETUP", { email: "g@setup.test", password: "guard-password-1" });
    await makeStore("live-guard", "LIVE", { email: "g@live.test", password: "guard-password-1" });
  });

  for (const c of cases) {
    it(`${c.method} ${c.path}: 403 STORE_NOT_LIVE in SETUP, passes the guard when LIVE`, async () => {
      const setup = await hit("setup-guard", c.path, c.method);
      // Modules a signup store doesn't have (ai-calling, support, ai-agents)
      // are refused before the guard with a plain 403; either way nothing runs.
      expect(setup.status).toBe(403);
      const body = await setup.json();
      if (body.code) expect(body).toMatchObject({ code: "STORE_NOT_LIVE", capability: c.capability });
      const live = await hit("live-guard", c.path, c.method);
      if (live.status === 403) expect((await live.json()).code).toBeUndefined(); // module gate, not the guard
      else expect(live.status).toBe(200);
    });
  }

  it("covers the core courier and WhatsApp routes with STORE_NOT_LIVE (not just a module refusal)", async () => {
    for (const p of ["/api/shipmozo/assign-courier", "/api/shipmozo/schedule-pickup", "/api/shipmozo/shipments/cancel", "/api/shipmozo/push-order", "/api/shipmozo/order-management/bulk-assign-courier", "/api/whatsapp/test-send", "/api/whatsapp/campaigns/send"]) {
      const res = await hit("setup-guard", p, "POST");
      expect((await res.json()).code).toBe("STORE_NOT_LIVE");
    }
  });

  it("leaves read-only routes open in SETUP", async () => {
    expect(resolveLiveOnlyRule("/api/shipmozo/rate-calculator", "POST")).toBe(null);
    expect(resolveLiveOnlyRule("/api/shipmozo/shipments/sync", "POST")).toBe(null);
    expect(resolveLiveOnlyRule("/api/ad-comments/sync", "POST")).toBe(null);
    expect(resolveLiveOnlyRule("/api/ad-comments/12/translate", "POST")).toBe(null);
    expect(resolveLiveOnlyRule("/api/shipmozo/ndr/ticket", "GET")).toBe(null);
    expect((await hit("setup-guard", "/api/shipmozo/rate-calculator", "POST")).status).toBe(200);
  });

  it("never touches the legacy stores", async () => {
    await platformDb.store.update({ where: { id: "zyvor" }, data: { status: "PAUSED" } });
    await refreshStoreRegistry();
    await expect(assertStoreLive("zyvor", "ai_call")).resolves.toBeUndefined();
    const u = await makeLegacyUser("zyvor", "guard@zyvor.test", "guard-password-1");
    expect((await hit("zyvor", "/api/shipmozo/assign-courier", "POST", u.id)).status).toBe(200);
    await platformDb.store.update({ where: { id: "zyvor" }, data: { status: "LIVE" } });
  });

  it("blocks the senders themselves (crons, webhooks, runners)", async () => {
    await expect(assertStoreLive("setup-guard", "ai_call")).rejects.toBeInstanceOf(StoreNotLiveError);
    await expect(assertStoreLive("no-such-store", "ai_call")).rejects.toBeInstanceOf(StoreNotLiveError);
    await expect(smPost("/push-order", {}, "setup-guard")).rejects.toBeInstanceOf(StoreNotLiveError);
    await expect(smPost("/schedule-pickup", {}, "setup-guard")).rejects.toBeInstanceOf(StoreNotLiveError);
    expect((await cancelShipmentForBrand("setup-guard", 1, true)).httpStatus).toBe(403);
    expect(await sendTemplate({ brand: "setup-guard", templateKey: "order_placed", to: "919876543210" })).toEqual({ ok: false, error: "store not live" });
    await expect(sendCampaign("setup-guard", 1)).rejects.toBeInstanceOf(StoreNotLiveError);
  });

  it("re-applies the guard when a LIVE store is paused", async () => {
    await platformDb.store.update({ where: { id: "live-guard" }, data: { status: "PAUSED" } });
    await refreshStoreRegistry();
    expect((await (await hit("live-guard", "/api/shipmozo/assign-courier", "POST")).json()).code).toBe("STORE_NOT_LIVE");
    await platformDb.store.update({ where: { id: "live-guard" }, data: { status: "LIVE" } });
    await refreshStoreRegistry();
  });
});
