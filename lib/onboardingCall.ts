// Onboarding call calendar: one shared calendar for every signup store, so
// two clients never get the same hour. Owner rules (2026-11-23): Monday to
// Saturday, 9:00 to 18:00 IST, one-hour calls. Server-only.
//
// A slot is taken when it is in OnboardingCallSlot (booked here; its
// startsAt primary key stops a double booking even under a race) or when
// another store's onboardingCallAt overlaps it (set by the Cal.com /
// Calendly webhook, app/api/webhooks/booking).
import { audit, platformDb } from "./platformDb";
import { markStepDone } from "./onboarding";
import { sendMail, appBaseUrl } from "./mailer";
import { callBookedMail, pocCallBookedMail } from "./mailTemplates";
import { isLegacyStoreId } from "./stores";

const IST_OFFSET_MS = 330 * 60_000;
const HOUR_MS = 3600_000;
export const CALL_FIRST_HOUR = 9; // first call starts 9:00 IST
export const CALL_LAST_HOUR = 17; // last call starts 17:00, ends 18:00
export const CALL_DAYS_AHEAD = 14;
export const CALL_MIN_LEAD_MS = 2 * HOUR_MS; // no booking less than 2h ahead

export class CallBookingError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
    this.name = "CallBookingError";
  }
}

export interface CallSlot {
  start: string; // ISO, UTC
  available: boolean;
  mine: boolean; // this store's current booking
}

export interface CallDay {
  date: string; // YYYY-MM-DD, IST
  slots: CallSlot[];
}

// Wall-clock IST parts of an instant.
function istParts(t: number) {
  const d = new Date(t + IST_OFFSET_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), day: d.getUTCDate(), dow: d.getUTCDay(), hour: d.getUTCHours(), min: d.getUTCMinutes() };
}

function istSlotStart(y: number, m: number, day: number, hour: number): number {
  return Date.UTC(y, m, day, hour) - IST_OFFSET_MS;
}

// Is `t` the start of a bookable hour (Mon-Sat, 9-17 IST on the hour)?
export function isCallSlotStart(t: number): boolean {
  const p = istParts(t);
  return p.dow !== 0 && p.min === 0 && new Date(t).getUTCSeconds() === 0 && p.hour >= CALL_FIRST_HOUR && p.hour <= CALL_LAST_HOUR;
}

// "Tue 25 Nov, 10:00-11:00 IST"
export function formatCallTime(t: Date): string {
  const s = t.getTime();
  const day = new Date(s).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  const hm = (x: number) => new Date(x).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
  return `${day}, ${hm(s)}-${hm(s + HOUR_MS)} IST`;
}

async function takenStarts(exceptStore: string, from: number, to: number): Promise<{ taken: Set<number>; mine: number | null }> {
  const [booked, external] = await Promise.all([
    platformDb.onboardingCallSlot.findMany({ where: { startsAt: { gte: new Date(from - HOUR_MS), lt: new Date(to) } } }),
    platformDb.store.findMany({ where: { onboardingCallAt: { gte: new Date(from - HOUR_MS), lt: new Date(to) } }, select: { id: true, onboardingCallAt: true } }),
  ]);
  const taken = new Set<number>();
  let mine: number | null = null;
  for (const b of booked) {
    if (b.storeId === exceptStore) mine = b.startsAt.getTime();
    else taken.add(b.startsAt.getTime());
  }
  // Webhook bookings may start off the hour: block every slot they overlap.
  for (const s of external) {
    if (s.id === exceptStore || !s.onboardingCallAt) continue;
    const a = s.onboardingCallAt.getTime();
    const first = Math.floor((a + IST_OFFSET_MS) / HOUR_MS) * HOUR_MS - IST_OFFSET_MS; // IST hour at or before a
    for (let t = first; t < a + HOUR_MS; t += HOUR_MS) if (t + HOUR_MS > a) taken.add(t);
  }
  return { taken, mine };
}

export async function listCallSlots(storeId: string, now = Date.now()): Promise<CallDay[]> {
  const today = istParts(now);
  const from = istSlotStart(today.y, today.m, today.day, 0);
  const to = from + (CALL_DAYS_AHEAD + 1) * 24 * HOUR_MS;
  const { taken, mine } = await takenStarts(storeId, from, to);
  const days: CallDay[] = [];
  for (let i = 0; i <= CALL_DAYS_AHEAD; i++) {
    const p = istParts(from + i * 24 * HOUR_MS);
    if (p.dow === 0) continue; // Sunday
    const slots: CallSlot[] = [];
    for (let h = CALL_FIRST_HOUR; h <= CALL_LAST_HOUR; h++) {
      const t = istSlotStart(p.y, p.m, p.day, h);
      if (t < now + CALL_MIN_LEAD_MS && t !== mine) continue;
      slots.push({ start: new Date(t).toISOString(), available: !taken.has(t) && t !== mine, mine: t === mine });
    }
    if (slots.length) days.push({ date: `${p.y}-${String(p.m + 1).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`, slots });
  }
  return days;
}

// Books (or moves) this store's call. Mails go after the booking and never
// undo it; a failed mail is logged and audited.
export async function bookCall(storeId: string, startIso: string, actor: string, headers?: Headers, now = Date.now()): Promise<{ at: string; when: string }> {
  if (isLegacyStoreId(storeId)) throw new CallBookingError("This store has no onboarding call");
  const store = await platformDb.store.findUnique({ where: { id: storeId }, include: { poc: true } });
  if (!store) throw new CallBookingError("Unknown store", 404);
  const t = Date.parse(startIso);
  if (!Number.isFinite(t) || !isCallSlotStart(t)) throw new CallBookingError("Pick a time from the calendar (Monday to Saturday, 9:00 to 18:00 IST)");
  if (t < now + CALL_MIN_LEAD_MS) throw new CallBookingError("That time is too soon. Pick a slot at least 2 hours from now.");
  if (t > now + (CALL_DAYS_AHEAD + 1) * 24 * HOUR_MS) throw new CallBookingError(`Pick a slot in the next ${CALL_DAYS_AHEAD} days`);
  const { taken } = await takenStarts(storeId, t, t + HOUR_MS);
  if (taken.has(t)) throw new CallBookingError("That slot was just taken. Pick another one.", 409);

  const at = new Date(t);
  const previous = await platformDb.onboardingCallSlot.findUnique({ where: { storeId } });
  if (previous?.startsAt.getTime() === t) return { at: at.toISOString(), when: formatCallTime(at) };
  try {
    await platformDb.$transaction(async (tx) => {
      await tx.onboardingCallSlot.deleteMany({ where: { storeId } });
      await tx.onboardingCallSlot.create({ data: { startsAt: at, storeId, bookedBy: actor } });
      await tx.store.update({ where: { id: storeId }, data: { onboardingCallAt: at } });
    });
  } catch (err) {
    // P2002 / SQLite UNIQUE: another store took the hour between check and write.
    if ((err as { code?: string }).code === "P2002" || /UNIQUE constraint/i.test((err as Error).message)) throw new CallBookingError("That slot was just taken. Pick another one.", 409);
    throw err;
  }
  await markStepDone(storeId, "book_call", "auto");
  const when = formatCallTime(at);
  await audit(actor, previous ? "call.rescheduled" : "call.booked", storeId, { at: at.toISOString(), from: previous?.startsAt.toISOString() ?? null });

  const base = appBaseUrl(headers);
  const pocName = store.poc?.status === "active" ? store.poc.name : "your onboarding manager";
  const send = async (what: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (err) {
      console.error(`[onboardingCall] ${storeId}: ${what} mail failed: ${(err as Error).message}`);
      await audit("system", "mail.failed", storeId, { what, error: (err as Error).message });
    }
  };
  if (store.contactEmail) {
    await send("call_booked", () => sendMail({ to: store.contactEmail!, ...callBookedMail({ name: store.contactName ?? "there", storeName: store.name, when, dashboardUrl: `${base}/${storeId}`, pocName }) }));
  }
  if (store.poc?.status === "active") {
    const contact = [store.contactName, store.contactEmail, store.contactPhone].filter(Boolean).join(", ");
    await send("poc_call_booked", () => sendMail({ to: store.poc!.email, ...pocCallBookedMail({ pocName: store.poc!.name, storeName: store.name, storeId, when, previous: previous ? formatCallTime(previous.startsAt) : null, contact, adminUrl: `${base}/admin?store=${storeId}` }) }));
  }
  return { at: at.toISOString(), when };
}
