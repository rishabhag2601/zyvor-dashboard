import { middleware } from "@/middleware";
import { mainDb } from "@/lib/db";
import { platformDb } from "@/lib/platformDb";
import { createZyvorSessionToken } from "@/lib/zyvorAuth";
import { sealSecret, revealSetting, isSealed } from "@/lib/secretBox";
import { refreshAutoSteps, connectionState } from "@/lib/integrations";
import { createSteps } from "@/lib/onboarding";
import { onboardingView } from "@/lib/onboardingView";
import { makeStore, req } from "./helpers";

describe("secret box", () => {
  it("seals and opens, and leaves plain legacy values alone", () => {
    const s = sealSecret("shpat_secret_value");
    expect(isSealed(s)).toBe(true);
    expect(s).not.toContain("shpat_secret_value");
    expect(revealSetting(s)).toBe("shpat_secret_value");
    expect(revealSetting("plain-token")).toBe("plain-token");
    expect(revealSetting(null)).toBe(null);
  });

  it("throws on a tampered value instead of returning garbage", () => {
    const s = sealSecret("abc");
    const bad = s.slice(0, -2) + (s.endsWith("A") ? "BB" : "AA");
    expect(() => revealSetting(bad)).toThrow();
  });
});

describe("setup checklist", () => {
  beforeAll(async () => {
    await makeStore("check-store", "SETUP", { email: "owner@check.test", password: "check-password-1" });
    await createSteps("check-store");
  });

  it("ticks steps the app can see for itself", async () => {
    await platformDb.store.update({ where: { id: "check-store" }, data: { emailVerifiedAt: new Date(), onboardingCallAt: new Date(Date.now() + 86400_000) } });
    await mainDb.setting.upsert({ where: { key: "check-store:shopify_access_token" }, create: { key: "check-store:shopify_access_token", value: sealSecret("shpat_x") }, update: {} });
    await refreshAutoSteps("check-store");
    const v = (await onboardingView("check-store"))!;
    const done = Object.fromEntries(v.steps.map((s) => [s.key, s.done]));
    expect(done).toMatchObject({ verify_email: true, connect_shopify: true, book_call: true, connect_meta: false, invite_team: false, go_live: false });
    expect(v.done).toBe(3);
    expect(v.total).toBe(8);
    expect(v.leftForLive).toContain("cod_rules");
    expect((await connectionState("check-store")).shopify).toBe(true);
  });
});

describe("tenant isolation", () => {
  beforeAll(async () => {
    await makeStore("iso-store", "SETUP", { email: "owner@iso.test", password: "iso-password-1" });
  });

  async function get(path: string) {
    const token = await createZyvorSessionToken(1, "admin", "iso-store");
    return middleware(req(path, { cookies: { "iso-store_session": token, active_store: "iso-store" } }));
  }

  it("refuses ?brand= / ?store= naming another store", async () => {
    expect((await get("/api/meta/insights?brand=zyvor")).status).toBe(403);
    expect((await get("/api/sync/meta-creatives?brand=all")).status).toBe(403);
    expect((await get("/api/shopify/install?store=towish")).status).toBe(403);
    expect((await get("/api/meta/insights?brand=iso-store")).status).toBe(200);
  });

  it("keeps a signup-store session out of /admin", async () => {
    const res = await get("/api/admin/stores");
    expect(res.status).toBe(401);
  });
});
