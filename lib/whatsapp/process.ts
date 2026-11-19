import { getDb, mainDb } from "../db";
import type { StoreId } from "../stores";
import { normalizePhone } from "./phone";
import { sendTemplate } from "./send";
import type { Trigger } from "./types";
import { isStoreLive } from "../storeStatus";

// The send-ready snapshot captured at enqueue time so the processor never has
// to re-parse a Shopify payload (and delayed sends survive payload changes).
export interface EventData {
  phone: string;
  name?: string;
  email?: string;
  orderName?: string;
  bodyVars: string[];
  buttonUrl?: string;
}

async function automationFor(brand: StoreId, trigger: Trigger) {
  return getDb(brand).waAutomation.findUnique({ where: { brand_trigger: { brand, trigger } } });
}

// Enqueue a lifecycle event iff its automation is enabled. Dedupes on
// (brand, dedupeKey) so retried/duplicate webhooks never double-send. Delay 0
// events are processed inline for immediate delivery; delayed ones wait for the
// worker (POST /api/whatsapp/process).
export async function enqueueEvent(
  brand: StoreId,
  trigger: Trigger,
  dedupeKey: string,
  data: EventData,
  opts: { delayMinutes?: number } = {}
): Promise<{ queued: boolean; reason?: string }> {
  const db = getDb(brand);
  const auto = await automationFor(brand, trigger);
  if (!auto?.enabled) return { queued: false, reason: "automation disabled" };
  if (!normalizePhone(data.phone)) return { queued: false, reason: "no phone" };

  const existing = await db.waEvent.findUnique({ where: { brand_dedupeKey: { brand, dedupeKey } } });
  if (existing) return { queued: false, reason: "duplicate" };

  const delayMinutes = opts.delayMinutes ?? auto.delayMinutes ?? 0;
  const runAt = new Date(Date.now() + delayMinutes * 60_000);
  const ev = await db.waEvent.create({
    data: { brand, type: trigger, dedupeKey, runAt, payload: JSON.stringify(data) },
  });

  if (delayMinutes === 0) await processEvent(brand, ev.id);
  return { queued: true };
}

// Abandoned-cart recovery sequence. Reads the abandoned_cart automation's
// config.steps ([{delayMinutes, discountCode}], escalating) — falling back to a
// single step at the automation's delayMinutes. Each step is its own dedupe'd
// event (cart:{token}:sN) so the whole sequence cancels together when the order
// is placed. The discount code fills the template's 3rd variable.
export async function enqueueCartRecovery(
  brand: StoreId,
  token: string,
  data: EventData
): Promise<{ queued: number; reason?: string }> {
  const db = getDb(brand);
  const auto = await automationFor(brand, "abandoned_cart");
  if (!auto?.enabled) return { queued: 0, reason: "automation disabled" };
  if (!normalizePhone(data.phone)) return { queued: 0, reason: "no phone" };

  const cfg = JSON.parse(auto.config || "{}");
  const steps: { delayMinutes: number; discountCode?: string }[] =
    Array.isArray(cfg.steps) && cfg.steps.length
      ? cfg.steps
      : [{ delayMinutes: auto.delayMinutes ?? 60, discountCode: cfg.discountCode }];

  let queued = 0;
  for (let i = 0; i < steps.length; i++) {
    const dedupeKey = `cart:${token}:s${i}`;
    if (await db.waEvent.findUnique({ where: { brand_dedupeKey: { brand, dedupeKey } } })) continue;
    const bodyVars = [...data.bodyVars];
    if (steps[i].discountCode) bodyVars[2] = steps[i].discountCode!; // {{3}} = discount code
    const runAt = new Date(Date.now() + (steps[i].delayMinutes ?? 0) * 60_000);
    await db.waEvent.create({
      data: { brand, type: "abandoned_cart", dedupeKey, runAt, payload: JSON.stringify({ ...data, bodyVars }) },
    });
    queued++;
  }
  return { queued };
}

// Cancel a still-pending event by dedupe key (e.g. abandoned-cart timer once
// the order is actually placed).
export async function cancelEvent(brand: StoreId, dedupeKey: string): Promise<void> {
  await getDb(brand).waEvent.updateMany({
    where: { brand, dedupeKey, status: "pending" },
    data: { status: "skipped", lastError: "superseded" },
  });
}

// Cancel every still-pending event whose dedupe key starts with a prefix —
// used to kill all steps of a cart-recovery sequence at once.
export async function cancelEventsByPrefix(brand: StoreId, prefix: string): Promise<void> {
  await getDb(brand).waEvent.updateMany({
    where: { brand, status: "pending", dedupeKey: { startsWith: prefix } },
    data: { status: "skipped", lastError: "superseded" },
  });
}

// Order placed → kill every pending cart-recovery step for that phone, from
// any source (Shopify checkout or Fastrr cart). processEvent's orderedSince()
// check covers orders that arrive by sync instead of webhook.
export async function cancelCartRecoveryForPhone(brand: StoreId, phone: string | null | undefined): Promise<number> {
  const last10 = (normalizePhone(phone) ?? "").slice(-10);
  if (last10.length !== 10) return 0;
  const db = getDb(brand);
  const pending = await db.waEvent.findMany({ where: { brand, type: "abandoned_cart", status: "pending" }, select: { id: true, payload: true } });
  const ids = pending
    .filter((e) => (normalizePhone((JSON.parse(e.payload) as EventData).phone) ?? "").endsWith(last10))
    .map((e) => e.id);
  if (!ids.length) return 0;
  await db.waEvent.updateMany({ where: { id: { in: ids } }, data: { status: "skipped", lastError: "customer ordered" } });
  return ids.length;
}

// Process a single queued event: re-check the automation is still on, send, and
// record the outcome + upsert the contact.
export async function processEvent(brand: StoreId, id: number): Promise<void> {
  const db = getDb(brand);
  const ev = await db.waEvent.findUnique({ where: { id } });
  if (!ev || ev.status !== "pending") return;
  await db.waEvent.update({ where: { id }, data: { status: "processing", attempts: { increment: 1 } } });

  // Go-live guard: drop (not hold) events of a store that isn't LIVE, so
  // going live never fires a backlog of stale messages.
  if (!(await isStoreLive(brand))) {
    await db.waEvent.update({ where: { id }, data: { status: "skipped", lastError: "store not live" } });
    return;
  }

  const trigger = ev.type as Trigger;
  const data: EventData = JSON.parse(ev.payload);

  const auto = await automationFor(brand, trigger);
  if (!auto?.enabled) {
    await db.waEvent.update({ where: { id }, data: { status: "skipped", lastError: "disabled at send time" } });
    return;
  }

  // Cart recovery: stop once the customer has ordered. Fastrr orders carry
  // no checkout token to cancel the sequence by, so match the phone against
  // orders synced since the cart was abandoned.
  if (trigger === "abandoned_cart" && (await orderedSince(brand, data.phone, ev.createdAt))) {
    await db.waEvent.updateMany({
      where: { brand, type: "abandoned_cart", status: "pending", dedupeKey: { startsWith: ev.dedupeKey.replace(/:s\d+$/, ":") } },
      data: { status: "skipped", lastError: "customer ordered" },
    });
    await db.waEvent.update({ where: { id }, data: { status: "skipped", lastError: "customer ordered" } });
    return;
  }

  await upsertContact(brand, data);

  const res = await sendTemplate({
    brand,
    templateKey: auto.templateKey,
    to: data.phone,
    bodyVars: data.bodyVars,
    buttonUrlSuffixes: data.buttonUrl ? { 0: data.buttonUrl } : undefined,
    trigger,
    orderName: data.orderName,
    contactName: data.name,
  });

  await db.waEvent.update({
    where: { id },
    data: { status: res.ok ? "done" : "failed", lastError: res.error ?? "" },
  });
}

// Drain all due pending events (called by the cron worker). Cross-brand: pulls
// from every brand's DB (mainDb covers shukham; zyvor and towish have their own
// files since their DB splits).
export async function processDueEvents(limit = 200): Promise<{ processed: number }> {
  const where = { status: "pending", runAt: { lte: new Date() } };
  const [mainDue, zyvorDue, towishDue] = await Promise.all([
    mainDb.waEvent.findMany({ where, orderBy: { runAt: "asc" }, take: limit }),
    getDb("zyvor").waEvent.findMany({ where, orderBy: { runAt: "asc" }, take: limit }),
    getDb("towish").waEvent.findMany({ where, orderBy: { runAt: "asc" }, take: limit }),
  ]);
  const due = [...mainDue, ...zyvorDue, ...towishDue]
    .sort((a, b) => a.runAt.getTime() - b.runAt.getTime())
    .slice(0, limit);
  for (const ev of due) await processEvent(ev.brand as StoreId, ev.id);
  return { processed: due.length };
}

async function orderedSince(brand: StoreId, phone: string, since: Date): Promise<boolean> {
  const last10 = (normalizePhone(phone) ?? "").slice(-10);
  if (last10.length !== 10) return false;
  const hit = await getDb(brand).order.findFirst({
    where: { brand, phone: { endsWith: last10 }, createdAt: { gte: since } },
    select: { id: true },
  });
  return !!hit;
}

async function upsertContact(brand: StoreId, data: EventData): Promise<void> {
  const phone = normalizePhone(data.phone);
  if (!phone) return;
  await getDb(brand).waContact.upsert({
    where: { brand_phone: { brand, phone } },
    update: {
      ...(data.name ? { name: data.name } : {}),
      ...(data.email ? { email: data.email } : {}),
      ...(data.orderName ? { lastOrderAt: new Date() } : {}),
    },
    create: { brand, phone, name: data.name ?? null, email: data.email ?? null, lastOrderAt: data.orderName ? new Date() : null },
  });
}
