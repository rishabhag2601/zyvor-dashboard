// Self-serve signup: creates a store in SETUP, its own DB, its first admin, a
// POC, the onboarding steps, and sends the mails. Server-only.
//
// Order matters: every step up to the admin user is undone if a later step
// fails (rollback()). Mails go last and never roll the store back: a failed
// mail is logged, audited and can be resent ("Resend email" banner).
// Idempotent on `signupKey`: the same form submitted twice returns the store
// made the first time.
import fs from "node:fs";
import { audit, platformDb } from "./platformDb";
import { applyStoreSchema } from "./storeSchema";
import { brandDbPath, storesDbDir, STORE_SLUG_RE } from "./dbPaths";
import { getDb, closeStoreDb } from "./db";
import { hashPassword, defaultModulesForRole, serializeModules } from "./zyvorAuth";
import { createSteps, sendVerificationMail } from "./onboarding";
import { refreshStoreRegistry } from "./storeRegistry";
import { sendMail, appBaseUrl } from "./mailer";
import { welcomeMail, pocNewStoreMail, type PocCard } from "./mailTemplates";
import { sendPlatformWhatsApp } from "./platformWhatsapp";
import { normalizePhone } from "./whatsapp/phone";
import { WEBSITE_PLATFORMS, platformLabel } from "./platforms";

export const ORDERS_BANDS = ["0-300", "300-1,000", "1,000-3,000", "3,000-10,000", "10,000+"] as const;
export const COURIER_CHOICES = [
  { value: "shipmozo", label: "Shipmozo" },
  { value: "shiprocket", label: "Shiprocket" },
  { value: "other", label: "Other / not decided" },
] as const;

// Slugs that would clash with a top-level route, a cookie name
// (`<slug>_session`) or an existing store.
const RESERVED_SLUGS = new Set([
  "zyvor", "towish", "shukham", "platform", "admin", "api", "login", "logout", "signup", "select-store",
  "track", "towish-track", "zyvor-login", "towish-login", "content-automation", "verify-email",
  "forgot-password", "reset-password", "icons", "static", "next", "favicon", "manifest", "offline", "sw",
  "active", "store", "stores", "settings", "help", "support", "www", "app", "dashboard",
]);

export interface SignupInput {
  name: string;
  brandName: string;
  email: string;
  phone: string;
  website: string; // the brand's own domain (any platform), e.g. towish.in
  platform: string; // WEBSITE_PLATFORMS value
  ordersBand: string;
  courierProvider: string;
  password: string;
  signupKey: string;
}

export class SignupError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
    this.name = "SignupError";
  }
}

export function normalizeShopifyDomain(raw: string): string | null {
  // People often paste the admin URL (admin.shopify.com/store/<handle>);
  // the handle is the myshopify subdomain.
  const admin = raw.trim().toLowerCase().match(/^(?:https?:\/\/)?admin\.shopify\.com\/store\/([a-z0-9][a-z0-9-]*)/);
  const d = admin ? admin[1] : raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const full = d.includes(".") ? d : `${d}.myshopify.com`;
  return /^[a-z0-9][a-z0-9-]{1,60}\.myshopify\.com$/.test(full) ? full : null;
}

// Signup asks for the brand's website on any platform (Shopify, WooCommerce,
// own site...), not the Shopify address. Accepts a pasted URL; keeps the bare
// host without "www.", path or port. Shopify's .myshopify.com address is
// collected when Shopify is connected (lib/integrations.ts).
export function normalizeWebsiteDomain(raw: string): string | null {
  const host = raw.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/\.$/, "").replace(/^www\./, "");
  if (host.length > 253) return null;
  const label = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
  return new RegExp(`^(?:${label}\\.)+[a-z]{2,24}$`).test(host) ? host : null;
}

export function validateSignup(raw: Record<string, unknown>): SignupInput {
  const str = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string).trim() : "");
  const name = str("name");
  const brandName = str("brandName");
  const email = str("email").toLowerCase();
  const phone = normalizePhone(str("phone"));
  const website = normalizeWebsiteDomain(str("website"));
  const platform = str("platform");
  const ordersBand = str("ordersBand");
  const courierProvider = str("courierProvider");
  const password = typeof raw.password === "string" ? raw.password : "";
  const signupKey = str("signupKey");

  if (name.length < 2 || name.length > 80) throw new SignupError("Enter your name");
  if (brandName.length < 2 || brandName.length > 60) throw new SignupError("Enter your brand name");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) throw new SignupError("Enter a valid work email");
  if (!phone) throw new SignupError("Enter a valid WhatsApp number");
  if (!WEBSITE_PLATFORMS.some((p) => p.value === platform)) throw new SignupError("Pick the platform your website runs on");
  if (!website) throw new SignupError("Enter your website domain, e.g. yourbrand.com");
  if (!(ORDERS_BANDS as readonly string[]).includes(ordersBand)) throw new SignupError("Pick your orders per month");
  if (!COURIER_CHOICES.some((c) => c.value === courierProvider)) throw new SignupError("Pick your courier aggregator");
  if (password.length < 10 || password.length > 200) throw new SignupError("Password must be at least 10 characters");
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(signupKey)) throw new SignupError("Reload the page and try again");
  return { name, brandName, email, phone, website, platform, ordersBand, courierProvider, password, signupKey };
}

export function slugBase(brandName: string): string {
  const s = brandName.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30).replace(/-+$/, "");
  return s.length >= 2 ? s : `store-${s || "x"}`;
}

async function uniqueSlug(brandName: string): Promise<string> {
  const base = slugBase(brandName);
  for (let n = 1; n < 100; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!STORE_SLUG_RE.test(id) || RESERVED_SLUGS.has(id)) continue;
    if (await platformDb.store.findUnique({ where: { id } })) continue;
    if (fs.existsSync(brandDbPath(id))) continue; // a leftover file is never reused
    return id;
  }
  throw new SignupError("Could not pick a URL for this brand name; try a different name", 409);
}

// Round-robin over active POCs (least recently assigned first), falling back
// to a platform admin. Manual mode (PlatformSetting poc_assignment=manual)
// leaves the store unassigned for an admin to pick.
export async function pickPoc(): Promise<{ id: number; name: string; email: string; phone: string | null; photoUrl: string | null; bookingUrl: string | null } | null> {
  const mode = await platformDb.platformSetting.findUnique({ where: { key: "poc_assignment" } });
  if (mode?.value === "manual") return null;
  const order = [{ lastAssignedAt: { sort: "asc" as const, nulls: "first" as const } }, { id: "asc" as const }];
  const poc =
    (await platformDb.platformUser.findFirst({ where: { role: "poc", status: "active" }, orderBy: order })) ??
    (await platformDb.platformUser.findFirst({ where: { role: "platform_admin", status: "active" }, orderBy: order }));
  if (!poc) return null;
  await platformDb.platformUser.update({ where: { id: poc.id }, data: { lastAssignedAt: new Date() } });
  return poc;
}

export interface SignupResult {
  storeId: string;
  userId: number;
  repeated: boolean;
  mails: { verification: boolean; welcome: boolean; poc: boolean | null };
}

export async function provisionStore(input: SignupInput, headers?: Headers): Promise<SignupResult> {
  // Same form submitted again: hand back the store made the first time.
  const earlier = await platformDb.store.findUnique({ where: { signupKey: input.signupKey } });
  if (earlier) {
    if (earlier.contactEmail !== input.email || earlier.status === "NEW") throw new SignupError("This signup is already in progress; reload the page", 409);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const user = await (getDb(earlier.id) as any).zyvorUser.findUnique({ where: { email: input.email } });
    return { storeId: earlier.id, userId: user.id, repeated: true, mails: { verification: false, welcome: false, poc: null } };
  }

  const maxSetup = Number(process.env.SIGNUP_MAX_SETUP_STORES ?? 20);
  const inSetup = await platformDb.store.count({ where: { status: { in: ["NEW", "SETUP"] }, legacy: false } });
  if (inSetup >= maxSetup) throw new SignupError("We're not taking new signups right now. Please try again in a few days.", 503);

  const id = await uniqueSlug(input.brandName);
  const dbPath = brandDbPath(id);
  let userId = 0;

  // 1. Store row, status NEW until everything below exists.
  await platformDb.store.create({
    data: {
      id,
      name: input.brandName,
      // A .myshopify.com address is already the Shopify domain; any other
      // site gets it when Shopify is connected.
      shopifyDomain: input.website.endsWith(".myshopify.com") ? input.website : null,
      domain: input.website,
      platform: input.platform,
      status: "NEW",
      courierProvider: input.courierProvider,
      ordersPerMonthBand: input.ordersBand,
      contactName: input.name,
      contactEmail: input.email,
      contactPhone: input.phone,
      signupKey: input.signupKey,
    },
  });

  let poc: Awaited<ReturnType<typeof pickPoc>> = null;
  try {
    // 2. The store's own DB with the brand schema.
    fs.mkdirSync(storesDbDir(), { recursive: true });
    await applyStoreSchema(dbPath);

    // 3. The client as store admin (all modules; middleware still drops the
    // ones a signup store doesn't have).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const user = await (getDb(id) as any).zyvorUser.create({
      data: {
        email: input.email,
        name: input.name,
        passwordHash: await hashPassword(input.password),
        role: "admin",
        status: "active",
        modules: serializeModules(defaultModulesForRole("admin")),
      },
    });
    userId = user.id;
    await platformDb.storeUserIndex.create({ data: { email: input.email, storeId: id } });

    // 4. POC.
    poc = await pickPoc();

    // 5. Onboarding steps, then SETUP.
    await createSteps(id);
    await platformDb.store.update({ where: { id }, data: { status: "SETUP", pocId: poc?.id ?? null } });
    await audit(`client:${input.email}`, "store.created", id, { name: input.brandName, website: input.website, platform: input.platform, ordersBand: input.ordersBand, courier: input.courierProvider });
    await audit("system", poc ? "poc.assigned" : "poc.unassigned", id, poc ? { pocId: poc.id, email: poc.email, how: "auto" } : { reason: "manual mode or no active POC" });
  } catch (err) {
    await rollback(id, input.email);
    throw err;
  }
  await refreshStoreRegistry();

  // 6-7. Mails (and WhatsApp). Never undo the store.
  const mails: SignupResult["mails"] = { verification: false, welcome: false, poc: poc ? false : null };
  const base = appBaseUrl(headers);
  const card: PocCard = poc
    ? { name: poc.name, email: poc.email, phone: poc.phone, photoUrl: poc.photoUrl, bookingUrl: poc.bookingUrl }
    : { name: "Our onboarding team", email: process.env.MAIL_FROM?.match(/<(.+)>/)?.[1] ?? "", bookingUrl: null };
  const attempt = async (what: keyof SignupResult["mails"], fn: () => Promise<unknown>) => {
    try {
      await fn();
      mails[what] = true;
    } catch (err) {
      console.error(`[signup] ${id}: ${what} mail failed: ${(err as Error).message}`);
      await audit("system", "mail.failed", id, { what, error: (err as Error).message });
    }
  };
  await attempt("verification", () => sendVerificationMail(id, input.email, input.name, headers));
  await attempt("welcome", () => sendMail({ to: input.email, ...welcomeMail({ name: input.name, storeName: input.brandName, dashboardUrl: `${base}/${id}`, poc: card }) }));
  if (poc) {
    await attempt("poc", () =>
      sendMail({
        to: poc!.email,
        ...pocNewStoreMail({
          pocName: poc!.name,
          storeName: input.brandName,
          storeId: id,
          contactName: input.name,
          contactEmail: input.email,
          contactPhone: input.phone,
          website: input.website,
          platform: platformLabel(input.platform),
          ordersBand: input.ordersBand,
          courier: input.courierProvider,
          adminUrl: `${base}/admin?store=${id}`,
        }),
      }),
    );
  }
  try {
    await sendPlatformWhatsApp(input.phone, [input.name, card.name, card.bookingUrl ?? `${base}/${id}`]);
  } catch (err) {
    await audit("system", "whatsapp.failed", id, { error: (err as Error).message });
  }

  return { storeId: id, userId, repeated: false, mails };
}

async function rollback(id: string, email: string): Promise<void> {
  const steps: [string, () => Promise<unknown>][] = [
    ["index", () => platformDb.storeUserIndex.deleteMany({ where: { storeId: id } })],
    ["steps", () => platformDb.onboardingStep.deleteMany({ where: { storeId: id } })],
    ["store", () => platformDb.store.deleteMany({ where: { id } })],
    ["db", async () => {
      await closeStoreDb(id);
      for (const suffix of ["", "-wal", "-shm", "-journal"]) fs.rmSync(brandDbPath(id) + suffix, { force: true });
    }],
  ];
  for (const [what, fn] of steps) {
    try {
      await fn();
    } catch (err) {
      console.error(`[signup] rollback of ${id} (${what}) failed: ${(err as Error).message}`);
    }
  }
  await audit(`client:${email}`, "store.rollback", id).catch(() => {});
}
