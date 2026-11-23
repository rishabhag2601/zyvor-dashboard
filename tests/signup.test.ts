import fs from "node:fs";
import { createHmac } from "node:crypto";
import { POST as signup } from "@/app/api/auth/signup/route";
import { POST as verifyEmail } from "@/app/api/auth/verify-email/route";
import { POST as booking } from "@/app/api/webhooks/booking/route";
import { platformDb } from "@/lib/platformDb";
import { getDb } from "@/lib/db";
import { brandDbPath } from "@/lib/dbPaths";
import { slugBase, normalizeShopifyDomain, normalizeWebsiteDomain } from "@/lib/provisioning";
import { isStoreId } from "@/lib/stores";
import { req, setCookies } from "./helpers";

const key = () => crypto.randomUUID().replace(/-/g, "");
const form = (over: Record<string, unknown> = {}) => ({
  name: "Asha Rao",
  brandName: "Acme Fashion",
  email: "asha@acme.test",
  phone: "98765 43210",
  platform: "woocommerce",
  website: "https://www.Acme-Fashion.in/collections/all",
  ordersBand: "300-1,000",
  courierProvider: "shiprocket",
  password: "long-enough-password",
  signupKey: key(),
  ...over,
});
const outbox = () => fs.readdirSync(process.env.MAILER_OUTBOX_DIR!).map((f) => fs.readFileSync(`${process.env.MAILER_OUTBOX_DIR}/${f}`, "utf8"));

describe("signup provisioning", () => {
  let pocA: number;
  let pocB: number;

  beforeAll(async () => {
    pocA = (await platformDb.platformUser.create({ data: { email: "poc-a@platform.test", name: "Priya Shah", role: "poc", bookingUrl: "https://cal.com/priya" } })).id;
    pocB = (await platformDb.platformUser.create({ data: { email: "poc-b@platform.test", name: "Ravi Kumar", role: "poc" } })).id;
    await platformDb.rateHit.deleteMany({});
  });

  it("validates on the server", async () => {
    expect(normalizeShopifyDomain("acme")).toBe("acme.myshopify.com");
    expect(normalizeShopifyDomain("acme.com")).toBe(null);
    expect(normalizeShopifyDomain("https://admin.shopify.com/store/idzf0p-v2")).toBe("idzf0p-v2.myshopify.com");
    expect(normalizeShopifyDomain("admin.shopify.com/store/acme/orders?x=1")).toBe("acme.myshopify.com");
    expect(normalizeShopifyDomain("https://acme.myshopify.com/admin")).toBe("acme.myshopify.com");
    expect(normalizeWebsiteDomain("towish.in")).toBe("towish.in");
    expect(normalizeWebsiteDomain("https://www.Zyvor.Fashion/products/x?y=1")).toBe("zyvor.fashion");
    expect(normalizeWebsiteDomain("shop.brand.co.in:443/")).toBe("shop.brand.co.in");
    for (const bad of ["acme", "acme.c", "-acme.com", "a..com", "acme shop.com", ""]) expect(normalizeWebsiteDomain(bad)).toBe(null);
    expect(slugBase("  Café Ünïcorn & Co!! ")).toBe("cafe-unicorn-co");
    for (const bad of [{ email: "nope" }, { phone: "123" }, { website: "acme" }, { password: "short" }, { ordersBand: "lots" }, { platform: "" }, { platform: "magento" }]) {
      const res = await signup(req("/api/auth/signup", { body: form(bad), headers: { "x-forwarded-for": "10.9.0.1" } }));
      expect(res.status).toBe(400);
    }
  });

  it("creates the store in SETUP with its DB, admin, POC, steps and mails, and logs the admin in", async () => {
    const before = outbox().length;
    const body = form();
    const res = await signup(req("/api/auth/signup", { body, headers: { "x-forwarded-for": "10.9.0.2" } }));
    expect(res.status).toBe(200);
    const d = await res.json();
    expect(d.store).toBe("acme-fashion");
    expect(d.mails).toEqual({ verification: true, welcome: true, poc: true });
    const c = setCookies(res);
    expect(c["acme-fashion_session"]).toBeTruthy();
    expect(c.active_store).toBe("acme-fashion");

    const store = await platformDb.store.findUnique({ where: { id: "acme-fashion" }, include: { steps: true } });
    expect(store!.status).toBe("SETUP");
    expect(store!.domain).toBe("acme-fashion.in");
    expect(store!.platform).toBe("woocommerce");
    expect(store!.shopifyDomain).toBe(null); // asked when Shopify is connected
    expect(store!.contactPhone).toBe("919876543210");
    expect(store!.pocId).toBe(pocA); // least recently assigned first
    expect(store!.steps.length).toBe(9);
    expect(store!.steps.every((s) => !s.done)).toBe(true);
    expect(fs.existsSync(brandDbPath("acme-fashion"))).toBe(true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const admin = await (getDb("acme-fashion") as any).zyvorUser.findUnique({ where: { email: "asha@acme.test" } });
    expect(admin.role).toBe("admin");
    expect(admin.passwordHash).not.toContain("long-enough");
    expect(isStoreId("acme-fashion")).toBe(true);
    expect(await platformDb.auditLog.count({ where: { storeId: "acme-fashion", action: "poc.assigned" } })).toBe(1);

    const mails = outbox().slice(before).join("\n");
    expect(mails).toContain("Subject: Confirm your email");
    expect(mails).toContain("Subject: Welcome, Acme Fashion is set up");
    expect(mails).toContain("Book your onboarding call from your dashboard"); // shared calendar, not the POC's own link
    expect(mails).toContain("Subject: New store assigned to you: Acme Fashion");

    // Same form again: same store, nothing new.
    const again = await signup(req("/api/auth/signup", { body, headers: { "x-forwarded-for": "10.9.0.2" } }));
    expect((await again.json()).store).toBe("acme-fashion");
    expect(await platformDb.store.count({ where: { name: "Acme Fashion" } })).toBe(1);
  });

  it("round-robins POCs and picks a fresh slug for the same brand name", async () => {
    const res = await signup(req("/api/auth/signup", { body: form({ email: "two@acme.test" }), headers: { "x-forwarded-for": "10.9.0.3" } }));
    const d = await res.json();
    expect(d.store).toBe("acme-fashion-2");
    expect((await platformDb.store.findUnique({ where: { id: "acme-fashion-2" } }))!.pocId).toBe(pocB);
  });

  it("leaves the store unassigned in manual mode", async () => {
    await platformDb.platformSetting.create({ data: { key: "poc_assignment", value: "manual" } });
    const d = await (await signup(req("/api/auth/signup", { body: form({ brandName: "Manual Co", email: "m@manual.test" }), headers: { "x-forwarded-for": "10.9.0.4" } }))).json();
    expect((await platformDb.store.findUnique({ where: { id: d.store } }))!.pocId).toBe(null);
    expect(d.mails.poc).toBe(null);
    await platformDb.platformSetting.delete({ where: { key: "poc_assignment" } });
  });

  it("rolls back everything when a step fails", async () => {
    const orig = await platformDb.onboardingStep.count();
    // A store DB file that already has tables makes the schema step fail.
    fs.writeFileSync(brandDbPath("boom-co"), "");
    const res = await signup(req("/api/auth/signup", { body: form({ brandName: "Boom Co", email: "b@boom.test" }), headers: { "x-forwarded-for": "10.9.0.5" } }));
    // The leftover file is skipped, so this one succeeds under -2...
    expect((await res.json()).store).toBe("boom-co-2");
    fs.rmSync(brandDbPath("boom-co"));

    // ...and a real failure (DB folder not writable) leaves nothing behind.
    const dir = process.env.STORES_DATABASE_DIR!;
    const notADir = `${dir}/../not-a-dir`;
    fs.writeFileSync(notADir, ""); // a file where the DB folder should be: mkdir fails
    process.env.STORES_DATABASE_DIR = notADir;
    const fail = await signup(req("/api/auth/signup", { body: form({ brandName: "Fail Co", email: "f@fail.test" }), headers: { "x-forwarded-for": "10.9.0.6" } }));
    process.env.STORES_DATABASE_DIR = dir;
    expect(fail.status).toBe(500);
    expect(await platformDb.store.findUnique({ where: { id: "fail-co" } })).toBe(null);
    expect(await platformDb.storeUserIndex.count({ where: { storeId: "fail-co" } })).toBe(0);
    expect(await platformDb.onboardingStep.count()).toBe(orig + 9);
    expect(await platformDb.auditLog.count({ where: { storeId: "fail-co", action: "store.rollback" } })).toBe(1);
  });

  it("rate-limits signups per IP", async () => {
    const ip = { "x-forwarded-for": "10.9.9.9" };
    for (let i = 0; i < 5; i++) await signup(req("/api/auth/signup", { body: form({ email: "nope" }), headers: ip })); // invalid, not counted
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await signup(req("/api/auth/signup", { body: form({ brandName: `Rl ${i}`, email: `rl${i}@x.test` }), headers: ip }))).status;
    expect(last).toBe(429);
  });

  it("verifies the email from the link and ticks the step", async () => {
    const mail = outbox().find((m) => m.includes("To: asha@acme.test") && m.includes("Confirm your email"))!;
    const token = mail.match(/verify-email\?token=([A-Za-z0-9_-]+)/)![1];
    const res = await verifyEmail(req("/api/auth/verify-email", { body: { token } }));
    expect((await res.json()).store).toBe("acme-fashion");
    const step = await platformDb.onboardingStep.findUnique({ where: { storeId_key: { storeId: "acme-fashion", key: "verify_email" } } });
    expect(step!.done).toBe(true);
    expect((await verifyEmail(req("/api/auth/verify-email", { body: { token } }))).status).toBe(400);
  });

  it("records a booked call from a signed Cal.com webhook", async () => {
    process.env.BOOKING_WEBHOOK_SECRET = "whsec-test";
    const body = JSON.stringify({ triggerEvent: "BOOKING_CREATED", payload: { startTime: "2026-11-21T10:30:00Z", attendees: [{ email: "asha@acme.test" }] } });
    const sig = createHmac("sha256", "whsec-test").update(body).digest("hex");
    const bad = await booking(new (await import("next/server")).NextRequest("https://dash.test/api/webhooks/booking", { method: "POST", body, headers: { "x-cal-signature-256": "00" } }));
    expect(bad.status).toBe(401);
    const res = await booking(new (await import("next/server")).NextRequest("https://dash.test/api/webhooks/booking", { method: "POST", body, headers: { "x-cal-signature-256": sig } }));
    expect((await res.json()).store).toBe("acme-fashion");
    const store = await platformDb.store.findUnique({ where: { id: "acme-fashion" }, include: { steps: { where: { key: "book_call" } } } });
    expect(store!.onboardingCallAt!.toISOString()).toBe("2026-11-21T10:30:00.000Z");
    expect(store!.steps[0].done).toBe(true);
    delete process.env.BOOKING_WEBHOOK_SECRET;
  });
});
