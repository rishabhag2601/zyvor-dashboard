// Logic of the platform admin console (/admin). Routes in app/api/admin/*
// check the session (lib/platformAuth.ts) and call these. Server-only.
import { platformDb, audit } from "./platformDb";
import { refreshStoreRegistry } from "./storeRegistry";
import { isLegacyStoreId } from "./stores";
import { stepsLeftForLive, markStepDone, ONBOARDING_STEPS, STEP_KEYS } from "./onboarding";
import { sendMail, appBaseUrl } from "./mailer";
import { storeLiveMail } from "./mailTemplates";
import { setCourierCredentials, IntegrationError } from "./integrations";
import { onboardingView } from "./onboardingView";
import { WEBSITE_PLATFORMS } from "./platforms";
import type { PlatformSessionUser } from "./platformAuth";

export class AdminError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
    this.name = "AdminError";
  }
}

const actorOf = (u: PlatformSessionUser) => `platform:${u.email}`;

// First platform admin, from PLATFORM_ADMIN_EMAIL (no password in env: they
// set one with the reset link on /admin/login). Only while no admin exists.
export async function ensureBootstrapAdmin(): Promise<void> {
  const email = process.env.PLATFORM_ADMIN_EMAIL?.trim().toLowerCase();
  if (!email) return;
  const admins = await platformDb.platformUser.count({ where: { role: "platform_admin" } });
  if (admins > 0) return;
  await platformDb.platformUser.upsert({
    where: { email },
    create: { email, name: process.env.PLATFORM_ADMIN_NAME?.trim() || email.split("@")[0], role: "platform_admin" },
    update: { role: "platform_admin", status: "active" },
  });
  await audit("system", "platform_user.bootstrap", null, { email });
}

// ── Stores ──────────────────────────────────────────────────────────────

export type Stage = "new" | "call_booked" | "in_setup" | "ready" | "live" | "paused";

export interface AdminStoreRow {
  id: string;
  name: string;
  status: string;
  legacy: boolean;
  stage: Stage;
  createdAt: string;
  liveAt: string | null;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  shopifyDomain: string | null;
  ordersPerMonthBand: string | null;
  courierProvider: string;
  emailVerified: boolean;
  poc: { id: number; name: string } | null;
  callAt: string | null;
  done: number;
  total: number;
  leftForLive: number;
}

const COUNTED = ONBOARDING_STEPS.filter((s) => s.key !== "go_live").map((s) => s.key);
const REQUIRED = ONBOARDING_STEPS.filter((s) => s.requiredForLive).map((s) => s.key);

export async function listAdminStores(user: PlatformSessionUser): Promise<AdminStoreRow[]> {
  const rows = await platformDb.store.findMany({
    where: user.role === "platform_admin" ? {} : { pocId: user.id },
    include: { steps: true, poc: true },
    orderBy: { createdAt: "desc" },
  });
  return rows.map((r) => {
    const done = new Set(r.steps.filter((s) => s.done).map((s) => s.key));
    const left = REQUIRED.filter((k) => !done.has(k)).length;
    const stage: Stage =
      r.status === "LIVE" ? "live"
      : r.status === "PAUSED" ? "paused"
      : left === 0 ? "ready"
      : COUNTED.filter((k) => done.has(k)).length > 2 ? "in_setup"
      : r.onboardingCallAt ? "call_booked"
      : "new";
    return {
      id: r.id, name: r.name, status: r.status, legacy: r.legacy, stage,
      createdAt: r.createdAt.toISOString(), liveAt: r.liveAt?.toISOString() ?? null,
      contactName: r.contactName, contactEmail: r.contactEmail, contactPhone: r.contactPhone,
      shopifyDomain: r.shopifyDomain, ordersPerMonthBand: r.ordersPerMonthBand, courierProvider: r.courierProvider,
      emailVerified: !!r.emailVerifiedAt,
      poc: r.poc ? { id: r.poc.id, name: r.poc.name } : null,
      callAt: r.onboardingCallAt?.toISOString() ?? null,
      done: r.legacy ? COUNTED.length : COUNTED.filter((k) => done.has(k)).length,
      total: COUNTED.length,
      leftForLive: r.legacy ? 0 : left,
    };
  });
}

async function visibleStore(user: PlatformSessionUser, storeId: string) {
  const store = await platformDb.store.findUnique({ where: { id: storeId } });
  if (!store || (user.role !== "platform_admin" && store.pocId !== user.id)) throw new AdminError("Store not found", 404);
  return store;
}

export async function adminStoreDetail(user: PlatformSessionUser, storeId: string) {
  const store = await visibleStore(user, storeId);
  const [view, log] = await Promise.all([
    store.legacy ? null : onboardingView(storeId),
    platformDb.auditLog.findMany({ where: { storeId }, orderBy: { at: "desc" }, take: 50 }),
  ]);
  return {
    store: { ...store, signupKey: undefined },
    onboarding: view,
    audit: log.map((a) => ({ at: a.at.toISOString(), actor: a.actor, action: a.action, detail: a.detail })),
  };
}

export interface StorePatch {
  pocId?: number | null;
  internalNotes?: string;
  step?: { key: string; done: boolean };
  courier?: { provider: string; publicKey: string; privateKey: string };
  platform?: string; // lib/platforms.ts value: fixes a wrong pick at signup
}

export async function patchStore(user: PlatformSessionUser, storeId: string, patch: StorePatch): Promise<void> {
  const store = await visibleStore(user, storeId);
  const actor = actorOf(user);
  if (patch.pocId !== undefined) {
    if (user.role !== "platform_admin") throw new AdminError("Only a platform admin can reassign the POC", 403);
    if (patch.pocId !== null) {
      const poc = await platformDb.platformUser.findUnique({ where: { id: patch.pocId } });
      if (!poc || poc.status !== "active") throw new AdminError("Pick an active team member");
    }
    await platformDb.store.update({ where: { id: storeId }, data: { pocId: patch.pocId } });
    await audit(actor, "poc.assigned", storeId, { from: store.pocId, to: patch.pocId });
  }
  if (patch.internalNotes !== undefined) {
    if (patch.internalNotes.length > 10_000) throw new AdminError("Notes are limited to 10,000 characters");
    await platformDb.store.update({ where: { id: storeId }, data: { internalNotes: patch.internalNotes } });
    await audit(actor, "notes.updated", storeId);
  }
  if (patch.step) {
    if (store.legacy) throw new AdminError("Legacy stores have no checklist");
    if (!STEP_KEYS.includes(patch.step.key) || patch.step.key === "go_live") throw new AdminError("Unknown step");
    await markStepDone(storeId, patch.step.key, actor, patch.step.done);
  }
  if (patch.platform !== undefined) {
    if (store.legacy) throw new AdminError("Legacy stores have no platform setting");
    if (!WEBSITE_PLATFORMS.some((p) => p.value === patch.platform)) throw new AdminError("Unknown platform");
    await platformDb.store.update({ where: { id: storeId }, data: { platform: patch.platform } });
    await audit(actor, "platform.changed", storeId, { from: store.platform, to: patch.platform });
    await refreshStoreRegistry();
  }
  if (patch.courier) {
    try {
      await setCourierCredentials(storeId, patch.courier.provider, patch.courier.publicKey, patch.courier.privateKey, actor);
    } catch (err) {
      if (err instanceof IntegrationError) throw new AdminError(err.message, err.status);
      throw err;
    }
  }
}

// Go live, pause and resume. Never offered for the three legacy stores:
// they are always LIVE and their guard never reads the platform DB.
export async function setStoreStatus(user: PlatformSessionUser, storeId: string, action: "go_live" | "pause" | "resume", headers?: Headers): Promise<{ status: string; mail?: string }> {
  const store = await visibleStore(user, storeId);
  if (store.legacy || isLegacyStoreId(storeId)) throw new AdminError("The original stores are always live", 400);
  const actor = actorOf(user);

  if (action === "go_live") {
    if (store.status !== "SETUP") throw new AdminError(`Only a store in setup can go live (this one is ${store.status})`);
    const left = await stepsLeftForLive(storeId);
    if (left.length) throw new AdminError(`${left.length} step${left.length === 1 ? "" : "s"} left: ${left.join(", ")}`, 409);
    await platformDb.store.update({ where: { id: storeId }, data: { status: "LIVE", liveAt: new Date() } });
    await markStepDone(storeId, "go_live", actor);
    await audit(actor, "store.live", storeId);
    await refreshStoreRegistry();
    let mail: string | undefined;
    if (store.contactEmail) {
      try {
        await sendMail({ to: store.contactEmail, ...storeLiveMail({ name: store.contactName ?? "there", storeName: store.name, dashboardUrl: `${appBaseUrl(headers)}/${storeId}` }) });
      } catch (err) {
        mail = `The store is live, but the email to the client failed: ${(err as Error).message}`;
        await audit("system", "mail.failed", storeId, { kind: "store_live", error: (err as Error).message });
      }
    }
    return { status: "LIVE", mail };
  }
  if (action === "pause") {
    if (store.status !== "LIVE" && store.status !== "SETUP") throw new AdminError(`Can't pause a ${store.status} store`);
    await platformDb.store.update({ where: { id: storeId }, data: { status: "PAUSED" } });
    await audit(actor, "store.paused", storeId, { from: store.status });
    await refreshStoreRegistry();
    return { status: "PAUSED" };
  }
  if (store.status !== "PAUSED") throw new AdminError("Only a paused store can be resumed");
  // Back to LIVE only if it had gone live before; otherwise back to setup.
  const to = store.liveAt ? "LIVE" : "SETUP";
  await platformDb.store.update({ where: { id: storeId }, data: { status: to } });
  await audit(actor, "store.resumed", storeId, { to });
  await refreshStoreRegistry();
  return { status: to };
}

// ── Team (POCs and admins) ──────────────────────────────────────────────

export async function listTeam() {
  const [users, mode, counts] = await Promise.all([
    platformDb.platformUser.findMany({ orderBy: { createdAt: "asc" } }),
    platformDb.platformSetting.findUnique({ where: { key: "poc_assignment" } }),
    platformDb.store.groupBy({ by: ["pocId"], where: { status: { in: ["NEW", "SETUP"] } }, _count: true }),
  ]);
  const open = new Map(counts.map((c) => [c.pocId, c._count]));
  return {
    assignment: mode?.value === "manual" ? "manual" : "round_robin",
    users: users.map((u) => ({
      id: u.id, email: u.email, name: u.name, role: u.role, status: u.status, phone: u.phone, photoUrl: u.photoUrl, bookingUrl: u.bookingUrl,
      hasPassword: !!u.passwordHash, openStores: open.get(u.id) ?? 0, lastAssignedAt: u.lastAssignedAt?.toISOString() ?? null,
    })),
  };
}

function cleanUrl(v: unknown, field: string): string | null {
  if (v == null || v === "") return null;
  if (typeof v !== "string" || !/^https:\/\/[^\s]+$/.test(v.trim())) throw new AdminError(`${field} must be an https:// link`);
  return v.trim();
}

export interface TeamInput {
  email?: string;
  name?: string;
  role?: string;
  status?: string;
  phone?: string | null;
  photoUrl?: string | null;
  bookingUrl?: string | null;
}

export async function addTeamMember(user: PlatformSessionUser, input: TeamInput) {
  const email = String(input.email ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AdminError("Enter a valid email");
  const name = String(input.name ?? "").trim();
  if (!name) throw new AdminError("Enter a name");
  const role = input.role === "platform_admin" ? "platform_admin" : "poc";
  if (await platformDb.platformUser.findUnique({ where: { email } })) throw new AdminError("That email is already on the team", 409);
  const created = await platformDb.platformUser.create({
    data: { email, name, role, phone: input.phone?.trim() || null, photoUrl: cleanUrl(input.photoUrl, "Photo"), bookingUrl: cleanUrl(input.bookingUrl, "Booking link") },
  });
  await audit(actorOf(user), "platform_user.added", null, { email, role });
  return created.id;
}

export async function updateTeamMember(user: PlatformSessionUser, id: number, input: TeamInput) {
  const target = await platformDb.platformUser.findUnique({ where: { id } });
  if (!target) throw new AdminError("Not found", 404);
  const data: Record<string, unknown> = {};
  if (input.name !== undefined) data.name = String(input.name).trim() || target.name;
  if (input.phone !== undefined) data.phone = input.phone?.trim() || null;
  if (input.photoUrl !== undefined) data.photoUrl = cleanUrl(input.photoUrl, "Photo");
  if (input.bookingUrl !== undefined) data.bookingUrl = cleanUrl(input.bookingUrl, "Booking link");
  if (input.role !== undefined) data.role = input.role === "platform_admin" ? "platform_admin" : "poc";
  if (input.status !== undefined) data.status = input.status === "disabled" ? "disabled" : "active";
  if (id === user.id && (data.status === "disabled" || data.role === "poc")) throw new AdminError("You can't deactivate or demote yourself");
  if ((data.status === "disabled" || data.role === "poc") && target.role === "platform_admin") {
    const admins = await platformDb.platformUser.count({ where: { role: "platform_admin", status: "active" } });
    if (admins <= 1) throw new AdminError("Keep at least one active platform admin");
  }
  await platformDb.platformUser.update({ where: { id }, data });
  await audit(actorOf(user), "platform_user.updated", null, { id, fields: Object.keys(data) });
}

export async function setAssignmentMode(user: PlatformSessionUser, mode: string) {
  const value = mode === "manual" ? "manual" : "round_robin";
  await platformDb.platformSetting.upsert({ where: { key: "poc_assignment" }, create: { key: "poc_assignment", value }, update: { value } });
  await audit(actorOf(user), "poc_assignment.set", null, { value });
}
