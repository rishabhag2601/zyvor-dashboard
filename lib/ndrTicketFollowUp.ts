import { getDb, mainDb } from "@/lib/db";
import { listNdrOrders, fetchNdrTrackingBulk, fetchTicketConversation, sendTicketComment, type NdrOrder } from "@/app/api/shipmozo/ndr";

// Daily follow-up on reattempt tickets for NDR orders the customer already
// agreed to on a call (2026-10-21, owner request, #4015). The customer is not
// called again once they agree (lib/voiceAgent/autoCalling.ts skips them),
// but Shipmozo often replies "arranging a re-attempt" and then nothing
// happens. The NDR auto-replier only comments when the courier scan changes,
// so a quiet ticket stayed quiet until the order went RTO.
//
// Once a day (scripts/ndr-ticket-followup-cron.mjs), for every NDR order
// that is still undelivered, was agreed on a call (AI re-delivery agreed and
// posted, or the NDR Call badge "Call Confirmed"), and has an open ticket
// with no message for QUIET_MS, post a comment that repeats what the
// customer said on the call and asks for the re-attempt date. It keeps
// going daily until the order leaves the NDR list or the ticket closes.
// Plain facts from the DB, no AI. Skipped: courier says refused, "Maximum
// attempts reached" (#3897), refused on call. No age limit (owner,
// 2026-10-21: "follow on ticket till delivered"), like the NDR calls. If
// Shipmozo closes the ticket, auto-raise opens a new one and this picks it up.
// Each comment is an NdrAction row (action FOLLOW_UP).
// Kill switch: Setting("zyvor:ndr_followup_enabled") = "false" (mainDb).

const STORE = "zyvor" as const;
const ENABLED_KEY = "zyvor:ndr_followup_enabled";
// Under 24h so a daily run is not pushed a day later by our own comment
// from yesterday's run landing a few seconds later in the minute.
const QUIET_MS = 20 * 3_600_000;
const BETWEEN_POSTS_MS = 1_000;
const IST_OFFSET_MS = 330 * 60_000;

export interface FollowUpResult {
  ok: boolean;
  disabled?: boolean;
  dryRun?: boolean;
  checked: number;
  agreed: number;
  posted: string[];
  failed: { order: string; error: string }[];
  skipped: Record<string, number>;
  previews?: { order: string; ticketId: string; comment: string }[];
  error?: string;
}

const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

// Ticket timestamps come as "19 Oct 2026 04:15 PM", IST.
export function parseTicketTime(s: string | null): number | null {
  const m = s?.match(/^(\d{1,2}) ([A-Za-z]{3}) (\d{4}) (\d{1,2}):(\d{2}) ([AP]M)$/);
  if (!m) return null;
  const month = MONTHS[m[2].toLowerCase()];
  if (month === undefined) return null;
  const hour = (Number(m[4]) % 12) + (m[6] === "PM" ? 12 : 0);
  return Date.UTC(Number(m[3]), month, Number(m[1]), hour, Number(m[5])) - IST_OFFSET_MS;
}

function istDate(ms: number): string {
  return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(new Date(ms));
}

function istIsoDate(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

type AgreedCall = { at: number; ai: boolean; dayTimeConfirmed: boolean };

// Agreed on a call: AI re-delivery agreed, or the NDR Call badge says Call
// Confirmed (staff, or set by the AI call). "Agreed — confirm day/time"
// (the transcript check confirmed the agreement but not the recorded day or
// time, so ndrCalling.ts posted nothing) counts as agreed too (owner,
// 2026-10-21); its comment leaves out the unconfirmed day and time.
// Dry-run calls never reached the courier and don't count.
function agreedCall(o: NdrOrder): AgreedCall | null {
  const ai = o.aiCall;
  const action = ai?.ticketAction ?? "";
  if (ai?.status === "DONE" && ai.outcome === "reattempt" && ai.lastCalledAt && !action.startsWith("DRY RUN")) {
    const dayTimeUnconfirmed = action.startsWith("Nothing posted — the recorded");
    if (!action.startsWith("Nothing posted") || dayTimeUnconfirmed) {
      return { at: new Date(ai.lastCalledAt).getTime(), ai: true, dayTimeConfirmed: !dayTimeUnconfirmed };
    }
  }
  if (o.ndrCallOutcome === "CALL_CONFIRMED" && o.ndrCallAt) return { at: new Date(o.ndrCallAt).getTime(), ai: false, dayTimeConfirmed: false };
  return null;
}

export function buildFollowUpComment(o: NdrOrder, call: AgreedCall, info: {
  lastScan: { status: string | null; date: string | null; time: string | null } | null;
  lastMessageAt: string | null;
  followUpNo: number;
  now: number;
}): string {
  const ai = call.ai ? o.aiCall : null;
  const lines: string[] = [];
  if (ai?.addressStatus === "corrected" && ai.correctedAddress) {
    lines.push(`Follow-up: the customer was contacted by phone on ${istDate(call.at)} and confirmed re-delivery to this updated address: ${ai.correctedAddress}.`);
  } else {
    lines.push(`Follow-up: the customer was contacted by phone on ${istDate(call.at)} and confirmed re-delivery at the same address.`);
  }
  if (ai?.preferredDate && call.dayTimeConfirmed) {
    const [y, m, d] = ai.preferredDate.split("-").map(Number);
    const when = [istDate(Date.UTC(y, m - 1, d, 6, 30)), ai.preferredTime].filter(Boolean).join(", ");
    lines.push(`Preferred delivery given by the customer: ${when}${ai.preferredDate < istIsoDate(info.now) ? " (this date has passed)" : ""}.`);
  }
  if (ai?.addressNote) lines.push(`Landmark / address note: ${ai.addressNote.replace(/[.\s]+$/, "")}.`);
  if (ai?.alternatePhone) lines.push(`Alternate contact number: ${ai.alternatePhone}.`);
  const scan = info.lastScan?.status?.trim();
  const scanWhen = [info.lastScan?.date, info.lastScan?.time].filter(Boolean).join(", ");
  lines.push(`The shipment is still not delivered.${scan ? ` Last courier scan: ${scan}${scanWhen ? ` (${scanWhen})` : ""}.` : ""}${info.lastMessageAt ? ` Last update on this ticket: ${info.lastMessageAt}.` : ""}`);
  lines.push("The customer is expecting this delivery. Please share the re-attempt date, and ask the courier to call the customer before delivery.");
  if (info.followUpNo > 1) lines.push(`This is follow-up #${info.followUpNo}.`);
  return lines.join("\n");
}

export async function runNdrTicketFollowUp(opts: { dryRun?: boolean; only?: string[] } = {}): Promise<FollowUpResult> {
  const dryRun = !!opts.dryRun;
  const result: FollowUpResult = { ok: true, dryRun, checked: 0, agreed: 0, posted: [], failed: [], skipped: {}, ...(dryRun ? { previews: [] } : {}) };
  const flag = await mainDb.setting.findUnique({ where: { key: ENABLED_KEY } });
  if (flag?.value === "false" && !dryRun) return { ...result, disabled: true };

  const list = await listNdrOrders({ store: STORE, force: true });
  if (!list.ok) return { ...result, ok: false, error: `NDR list unavailable: ${list.error ?? "unknown error"}` };
  const skip = (why: string) => { result.skipped[why] = (result.skipped[why] ?? 0) + 1; };
  const now = Date.now();

  const candidates: { o: NdrOrder; call: AgreedCall }[] = [];
  for (const o of list.orders) {
    if (opts.only && !opts.only.includes(o.order ?? "")) continue;
    result.checked++;
    const call = agreedCall(o);
    if (!call) { skip("not agreed on a call"); continue; }
    result.agreed++;
    if (!o.order || !o.awb) { skip("no order/AWB"); continue; }
    if (!o.ticketId) { skip("no open ticket"); continue; }
    if (o.ndrCallOutcome === "REFUSED_ON_CALL" || o.aiCall?.outcome === "refused") { skip("refused on call"); continue; }
    candidates.push({ o, call });
  }
  if (candidates.length === 0) return result;

  const db = getDb(STORE);
  const tracking = await fetchNdrTrackingBulk(STORE, candidates.map((c) => c.o.awb!));
  for (const { o, call } of candidates) {
    const t = tracking[o.awb!];
    if (!t?.ok) { result.failed.push({ order: o.order!, error: "courier tracking unavailable, nothing posted" }); continue; }
    if (t.refused) { skip("courier says refused"); continue; }
    if (/maximum attempts/i.test(t.latestScan?.status ?? t.currentStatus ?? "")) { skip("max attempts reached"); continue; }

    const conv = await fetchTicketConversation(o.ticketId!);
    if (!conv.ok) { result.failed.push({ order: o.order!, error: `ticket unreadable: ${conv.error ?? "unknown error"}` }); continue; }
    if (conv.status && conv.status.toLowerCase() !== "open") { skip("ticket closed"); continue; }
    const last = conv.messages[conv.messages.length - 1];
    const lastAt = parseTicketTime(last?.createdAt ?? conv.lastUpdated);
    if (lastAt === null) { result.failed.push({ order: o.order!, error: `unreadable ticket time "${last?.createdAt ?? conv.lastUpdated}"` }); continue; }
    if (now - lastAt < QUIET_MS) { skip("ticket active in last 20h"); continue; }

    const earlier = await db.ndrAction.count({ where: { brand: STORE, orderId: o.order!, action: "FOLLOW_UP", status: "COMMENT_POSTED" } });
    const comment = buildFollowUpComment(o, call, { lastScan: t.latestScan, lastMessageAt: last?.createdAt ?? conv.lastUpdated, followUpNo: earlier + 1, now });
    if (dryRun) { result.previews!.push({ order: o.order!, ticketId: o.ticketId!, comment }); continue; }

    const sent = await sendTicketComment({ ticketId: o.ticketId!, comment });
    await db.ndrAction.create({
      data: { brand: STORE, orderId: o.order!, awb: o.awb, action: "FOLLOW_UP", status: sent.ok ? "COMMENT_POSTED" : "FAILED", ticketId: conv.ticketId, responseNote: sent.ok ? comment : sent.message },
    });
    if (sent.ok) result.posted.push(o.order!);
    else result.failed.push({ order: o.order!, error: sent.message });
    await new Promise((res) => setTimeout(res, BETWEEN_POSTS_MS));
  }
  if (result.posted.length) console.log(`[ndr follow-up] posted ${result.posted.length}: ${result.posted.join(" ")}`);
  return result;
}
