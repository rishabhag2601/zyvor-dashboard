import { POST as unifiedLogin } from "@/app/api/auth/unified-login/route";
import { POST as forgot } from "@/app/api/auth/forgot-password/route";
import { POST as reset } from "@/app/api/auth/reset-password/route";
import { middleware } from "@/middleware";
import { platformDb } from "@/lib/platformDb";
import { createZyvorSessionToken } from "@/lib/zyvorAuth";
import { createSessionToken } from "@/lib/auth";
import { makeStore, makeLegacyUser, req, setCookies, latestMail } from "./helpers";

describe("unified login", () => {
  beforeAll(async () => {
    await makeStore("acme-auth", "SETUP", { email: "owner@acme.test", password: "acme-password-1" });
    await makeStore("beta-auth", "SETUP", { email: "multi@x.test", password: "multi-password-1" });
    await makeStore("gamma-auth", "SETUP", { email: "multi@x.test", password: "multi-password-1" });
    await makeLegacyUser("zyvor", "admin@zyvor.test", "zyvor-password-1");
  });

  it("logs a signup store user into their store", async () => {
    const res = await unifiedLogin(req("/api/auth/unified-login", { body: { email: "OWNER@acme.test", password: "acme-password-1" } }));
    expect(res.status).toBe(200);
    expect((await res.json()).redirect).toBe("/acme-auth");
    const c = setCookies(res);
    expect(c["acme-auth_session"]).toBeTruthy();
    expect(c.active_store).toBe("acme-auth");
  });

  it("logs a Zyvor user into Zyvor with Zyvor's own cookie", async () => {
    const res = await unifiedLogin(req("/api/auth/unified-login", { body: { email: "admin@zyvor.test", password: "zyvor-password-1" } }));
    expect((await res.json()).redirect).toBe("/zyvor");
    expect(setCookies(res).zyvor_session).toBeTruthy();
  });

  it("sends a user of several stores to the picker", async () => {
    const res = await unifiedLogin(req("/api/auth/unified-login", { body: { email: "multi@x.test", password: "multi-password-1" } }));
    expect((await res.json()).redirect).toBe("/select-store");
    const c = setCookies(res);
    expect(c["beta-auth_session"] && c["gamma-auth_session"]).toBeTruthy();
  });

  it("gives the same error for a wrong password and an unknown email, then rate-limits", async () => {
    const a = await unifiedLogin(req("/api/auth/unified-login", { body: { email: "owner@acme.test", password: "nope-nope-nope" } }));
    const b = await unifiedLogin(req("/api/auth/unified-login", { body: { email: "nobody@acme.test", password: "nope-nope-nope" } }));
    expect(a.status).toBe(401);
    expect(await a.json()).toEqual(await b.json());
    for (let i = 0; i < 4; i++) await unifiedLogin(req("/api/auth/unified-login", { body: { email: "owner@acme.test", password: "x" + i } }));
    const locked = await unifiedLogin(req("/api/auth/unified-login", { body: { email: "owner@acme.test", password: "acme-password-1" } }));
    expect(locked.status).toBe(429);
    await platformDb.rateHit.deleteMany({});
  });
});

describe("password reset", () => {
  it("answers the same for unknown emails and resets every store login of a known one", async () => {
    const unknown = await forgot(req("/api/auth/forgot-password", { body: { email: "ghost@x.test" } }));
    const known = await forgot(req("/api/auth/forgot-password", { body: { email: "multi@x.test" } }));
    expect(await unknown.json()).toEqual(await known.json());
    const mail = latestMail();
    expect(mail).toContain("To: multi@x.test");
    const token = mail.match(/reset-password\?token=([A-Za-z0-9_-]+)/)![1];

    expect((await reset(req("/api/auth/reset-password", { body: { token, password: "short" } }))).status).toBe(400);
    expect((await reset(req("/api/auth/reset-password", { body: { token, password: "brand-new-password" } }))).status).toBe(200);
    expect((await reset(req("/api/auth/reset-password", { body: { token, password: "brand-new-password" } }))).status).toBe(400); // used

    const login = await unifiedLogin(req("/api/auth/unified-login", { body: { email: "multi@x.test", password: "brand-new-password" } }));
    const c = setCookies(login);
    expect(c["beta-auth_session"] && c["gamma-auth_session"]).toBeTruthy();
  });
});

describe("middleware with signup stores", () => {
  it("sends a logged-out visitor of a signup store to /login?store=", async () => {
    const res = await middleware(req("/acme-auth"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://dash.test/login?store=acme-auth");
  });

  it("redirects the old per-brand login URLs", async () => {
    const res = await middleware(req("/zyvor-login"));
    expect(res.headers.get("location")).toBe("https://dash.test/login?store=zyvor");
  });

  it("lets a store's own session in and refuses another store's", async () => {
    const user = await platformDb.storeUserIndex.findFirst({ where: { storeId: "acme-auth" } });
    expect(user).toBeTruthy();
    const own = await createZyvorSessionToken(1, "admin", "acme-auth");
    const ok = await middleware(req("/acme-auth", { cookies: { "acme-auth_session": own } }));
    expect(ok.status).toBe(200);
    // A Zyvor token copied into acme's cookie does not verify.
    const zyvor = await createZyvorSessionToken(1, "admin", "zyvor");
    const bad = await middleware(req("/acme-auth", { cookies: { "acme-auth_session": zyvor } }));
    expect(bad.headers.get("location")).toBe("https://dash.test/login?store=acme-auth");
    // Shukham's shared session never opens a signup store.
    const shared = await createSessionToken();
    const bad2 = await middleware(req("/acme-auth", { cookies: { shukham_session: shared } }));
    expect(bad2.headers.get("location")).toBe("https://dash.test/login?store=acme-auth");
  });

  it("refuses modules a signup store doesn't have, even for its admin", async () => {
    const own = await createZyvorSessionToken(1, "admin", "acme-auth");
    const page = await middleware(req("/acme-auth/ai-calling", { cookies: { "acme-auth_session": own, active_store: "acme-auth" } }));
    expect(page.status).toBe(307);
    const api = await middleware(req("/api/ai-calling/orders", { cookies: { "acme-auth_session": own, active_store: "acme-auth" } }));
    expect(api.status).toBe(403);
  });

  it("keeps Shukham's shared password login working, on the new and the old cookie name", async () => {
    const shared = await createSessionToken();
    expect((await middleware(req("/shukham", { cookies: { shukham_session: shared } }))).status).toBe(200);
    expect((await middleware(req("/shukham", { cookies: { towish_session: shared } }))).status).toBe(200);
    expect((await middleware(req("/shukham"))).headers.get("location")).toBe("https://dash.test/select-store");
  });
});
