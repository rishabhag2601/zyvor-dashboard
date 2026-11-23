import { middleware } from "@/middleware";
import { mainDb, getDb } from "@/lib/db";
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
    expect(done).toMatchObject({ verify_email: true, connect_store: true, book_call: true, connect_meta: false, invite_team: false, go_live: false });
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

describe("Shopify OAuth for signup stores", () => {
  beforeAll(async () => {
    process.env.PLATFORM_SHOPIFY_CLIENT_ID = "test-client";
    process.env.PLATFORM_SHOPIFY_CLIENT_SECRET = "test-app-secret";
    await makeStore("oauth-store", "SETUP", { email: "owner@oauth.test", password: "oauth-password-1" });
    await platformDb.store.update({ where: { id: "oauth-store" }, data: { shopifyDomain: "oauth-store.myshopify.com", emailVerifiedAt: new Date() } });
  });
  afterAll(() => {
    delete process.env.PLATFORM_SHOPIFY_CLIENT_ID;
    delete process.env.PLATFORM_SHOPIFY_CLIENT_SECRET;
  });

  it("builds an install URL for the store's own domain with a signed state", async () => {
    const { shopifyInstallUrl } = await import("@/lib/integrations");
    const { url, state } = await shopifyInstallUrl("oauth-store", "https://dash.test/api/onboarding/shopify/callback");
    expect(url.startsWith("https://oauth-store.myshopify.com/admin/oauth/authorize?")).toBe(true);
    expect(state.startsWith("oauth-store.")).toBe(true);
  });

  it("takes the .myshopify.com address at connect time when signup had only the website", async () => {
    const { shopifyInstallUrl } = await import("@/lib/integrations");
    await platformDb.store.update({ where: { id: "oauth-store" }, data: { shopifyDomain: null } });
    await expect(shopifyInstallUrl("oauth-store", "https://dash.test/cb")).rejects.toThrow(/myshopify\.com address first/);
    await expect(shopifyInstallUrl("oauth-store", "https://dash.test/cb", "oauth-store.com")).rejects.toThrow(/Enter your \.myshopify\.com/);
    const { url } = await shopifyInstallUrl("oauth-store", "https://dash.test/cb", "https://admin.shopify.com/store/oauth-store");
    expect(url.startsWith("https://oauth-store.myshopify.com/admin/oauth/authorize?")).toBe(true);
    await platformDb.store.update({ where: { id: "oauth-store" }, data: { shopifyDomain: "oauth-store.myshopify.com" } });
  });

  it("refuses a callback with a forged state, another store's session, or a bad Shopify signature", async () => {
    const { shopifyInstallUrl, completeShopifyOAuth, verifyShopifyCallbackHmac } = await import("@/lib/integrations");
    const { createHmac } = await import("node:crypto");
    const { state } = await shopifyInstallUrl("oauth-store", "https://dash.test/cb");
    const signed = (p: Record<string, string>) => {
      const q = new URLSearchParams(p);
      const msg = [...q.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("&");
      q.set("hmac", createHmac("sha256", "test-app-secret").update(msg).digest("hex"));
      return q;
    };
    const good = signed({ code: "c", shop: "oauth-store.myshopify.com", state, timestamp: "1" });
    expect(verifyShopifyCallbackHmac(good)).toBe(true);
    const forged = state.replace(/^oauth-store\./, "zyvor.");
    await expect(completeShopifyOAuth(signed({ code: "c", shop: "oauth-store.myshopify.com", state: forged }), forged, "zyvor", "t")).rejects.toThrow(/expired/);
    await expect(completeShopifyOAuth(good, state, "other-store", "t")).rejects.toThrow(/Log in to this store/);
    const tampered = new URLSearchParams(good);
    tampered.set("shop", "evil.myshopify.com");
    await expect(completeShopifyOAuth(tampered, state, "oauth-store", "t")).rejects.toThrow(/signature/);
    await expect(completeShopifyOAuth(signed({ code: "c", shop: "evil.myshopify.com", state }), state, "oauth-store", "t")).rejects.toThrow(/You approved evil/);
    // The shop in the state is signed too.
    const [sid, nonce, , mac] = state.split(".");
    const swapped = [sid, nonce, Buffer.from("evil.myshopify.com").toString("base64url"), mac].join(".");
    await expect(completeShopifyOAuth(signed({ code: "c", shop: "evil.myshopify.com", state: swapped }), swapped, "oauth-store", "t")).rejects.toThrow(/expired/);
  });
});

describe("signup store sync", () => {
  it("reports each SETUP/LIVE signup store and never the legacy stores", async () => {
    const { syncSignupStores } = await import("@/lib/integrations");
    const r = await syncSignupStores();
    expect(r.map((s) => s.storeId)).not.toContain("zyvor");
    const iso = r.find((s) => s.storeId === "iso-store")!;
    expect(iso).toMatchObject({ orders: "not_connected", meta: "not_connected" });
  });
});

describe("store platform", () => {
  beforeAll(async () => {
    await makeStore("woo-store", "SETUP", { email: "owner@woo.test", password: "woo-password-1" });
    await createSteps("woo-store");
    await platformDb.store.update({ where: { id: "woo-store" }, data: { platform: "woocommerce", domain: "woo.test", emailVerifiedAt: new Date() } });
    await makeStore("own-site-store", "SETUP");
    await createSteps("own-site-store");
    await platformDb.store.update({ where: { id: "own-site-store" }, data: { platform: "custom" } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("labels the connect step by platform, and a call-connected site goes to the call", async () => {
    const woo = (await onboardingView("woo-store"))!.steps.find((s) => s.key === "connect_store")!;
    expect(woo).toMatchObject({ label: "Connect WooCommerce", owner: "you" });
    const own = (await onboardingView("own-site-store"))!.steps.find((s) => s.key === "connect_store")!;
    expect(own).toMatchObject({ label: "Connect your website", owner: "call" });
    expect((await onboardingView("check-store"))!.steps.find((s) => s.key === "connect_store")!.label).toBe("Connect Shopify");
  });

  it("refuses connecting another platform than the one picked at signup", async () => {
    const { connectShopifyToken, connectWooCommerce } = await import("@/lib/integrations");
    await expect(connectShopifyToken("woo-store", "shpat_" + "a".repeat(32), "t", "woo-store.myshopify.com")).rejects.toThrow(/set up for WooCommerce/);
    await expect(connectWooCommerce("check-store", "x.test", "ck_" + "a".repeat(40), "cs_" + "b".repeat(40), "t")).rejects.toThrow(/set up for Shopify/);
  });

  it("checks the keys live, saves them sealed, imports orders and ticks the step", async () => {
    const { connectWooCommerce, connectionState } = await import("@/lib/integrations");
    const order = {
      id: 7, number: "1007", status: "processing", date_created_gmt: "2026-11-20T10:00:00", total: "1499.00", payment_method: "cod",
      billing: { first_name: "Asha", last_name: "Rao", phone: "9876543210", email: "asha@woo.test" },
      line_items: [{ name: "Kurta", quantity: 2, sku: "K1", product_id: 55 }],
    };
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      if (url.includes("cs_" + "0".repeat(40))) return new Response("{}", { status: 401 });
      return new Response(JSON.stringify([order]), { status: 200, headers: { "x-wp-totalpages": "1" } });
    });
    await expect(connectWooCommerce("woo-store", "woo.test", "ck_" + "a".repeat(40), "cs_" + "0".repeat(40), "t")).rejects.toThrow(/refused the keys/);
    await expect(connectWooCommerce("woo-store", "woo.test", "nope", "cs_" + "b".repeat(40), "t")).rejects.toThrow(/consumer key/);
    const r = await connectWooCommerce("woo-store", "https://www.woo.test/shop", "ck_" + "a".repeat(40), "cs_" + "b".repeat(40), "t");
    expect(r).toEqual({ site: "woo.test", imported: 1 });
    expect(calls.every((u) => u.startsWith("https://woo.test/wp-json/wc/v3/orders?"))).toBe(true);
    const secret = await mainDb.setting.findUnique({ where: { key: "woo-store:woocommerce_consumer_secret" } });
    expect(isSealed(secret!.value)).toBe(true);
    const o = await getDb("woo-store").order.findUnique({ where: { id: "woo:7" } });
    expect(o).toMatchObject({ name: "#1007", customerName: "Asha Rao", totalPrice: 1499, financialStatus: "PENDING", fulfillmentStatus: "UNFULFILLED", lineItemCount: 2 });
    expect((await connectionState("woo-store")).store).toBe(true);
    expect((await onboardingView("woo-store"))!.steps.find((s) => s.key === "connect_store")!.done).toBe(true);
  });
});

describe("onboarding call calendar", () => {
  // Monday 23 Nov 2026, 00:00 IST.
  const NOW = Date.parse("2026-11-23T00:00:00+05:30");
  const at = (s: string) => new Date(s).toISOString();
  beforeAll(async () => {
    for (const id of ["cal-a", "cal-b", "cal-c"]) {
      await makeStore(id, "SETUP");
      await createSteps(id);
      await platformDb.store.update({ where: { id }, data: { contactEmail: null } });
    }
  });

  it("offers Monday to Saturday, 9:00-18:00 IST, one-hour slots, no Sundays", async () => {
    const { listCallSlots } = await import("@/lib/onboardingCall");
    const days = await listCallSlots("cal-a", NOW);
    expect(days[0].date).toBe("2026-11-23");
    expect(days.some((d) => d.date === "2026-11-29")).toBe(false); // Sunday
    expect(days[0].slots.map((s) => s.start)).toEqual(Array.from({ length: 9 }, (_, i) => at(`2026-11-23T${String(9 + i).padStart(2, "0")}:00:00+05:30`)));
  });

  it("books one store per hour, frees the old hour on reschedule, and refuses bad times", async () => {
    const { listCallSlots, bookCall } = await import("@/lib/onboardingCall");
    const ten = at("2026-11-24T10:00:00+05:30");
    expect((await bookCall("cal-a", ten, "client:a", undefined, NOW)).when).toMatch(/10:00-11:00 IST/);
    expect((await onboardingView("cal-a"))!.steps.find((s) => s.key === "book_call")!.done).toBe(true);
    await expect(bookCall("cal-b", ten, "client:b", undefined, NOW)).rejects.toThrow(/just taken/);
    const tue = (await listCallSlots("cal-b", NOW)).find((d) => d.date === "2026-11-24")!;
    expect(tue.slots.find((s) => s.start === ten)).toMatchObject({ available: false, mine: false });
    expect((await listCallSlots("cal-a", NOW)).find((d) => d.date === "2026-11-24")!.slots.find((s) => s.start === ten)).toMatchObject({ mine: true });
    await bookCall("cal-a", at("2026-11-24T11:00:00+05:30"), "client:a", undefined, NOW);
    await bookCall("cal-b", ten, "client:b", undefined, NOW); // freed
    for (const bad of ["2026-11-29T10:00:00+05:30", "2026-11-24T08:00:00+05:30", "2026-11-24T18:00:00+05:30", "2026-11-24T10:30:00+05:30", "2026-12-30T10:00:00+05:30"]) {
      await expect(bookCall("cal-c", at(bad), "client:c", undefined, NOW)).rejects.toThrow();
    }
    await expect(bookCall("cal-c", at("2026-11-23T01:00:00+05:30"), "client:c", undefined, NOW)).rejects.toThrow();
  });

  it("treats a call booked through the Cal.com/Calendly webhook as taken", async () => {
    const { bookCall } = await import("@/lib/onboardingCall");
    await platformDb.store.update({ where: { id: "cal-c" }, data: { onboardingCallAt: new Date("2026-11-25T14:30:00+05:30") } });
    await expect(bookCall("cal-a", at("2026-11-25T14:00:00+05:30"), "client:a", undefined, NOW)).rejects.toThrow(/just taken/);
    await expect(bookCall("cal-a", at("2026-11-25T15:00:00+05:30"), "client:a", undefined, NOW)).rejects.toThrow(/just taken/);
    await bookCall("cal-a", at("2026-11-25T16:00:00+05:30"), "client:a", undefined, NOW);
  });
});
