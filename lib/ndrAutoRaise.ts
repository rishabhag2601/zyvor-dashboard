import { getDb, mainDb } from "@/lib/db";
import { listNdrOrders, fetchNdrTrackingBulk, queueNdrAction } from "@/app/api/shipmozo/ndr";

// Automatic "Reattempt shipment" tickets for new NDR orders (2026-10-17,
// owner request). Before this, a ticket was only raised when staff pressed
// "Auto-raise reattempt for all" (or when an AI call agreed a re-delivery on
// an order with no ticket). An NDR order with no open ticket now gets one on
// the next cron pass, so the AI call result (lib/voiceAgent/ndrCalling.ts)
// lands on a ticket the Shipmozo agents already watch.
//
// Same raise path and comment as the button (queueNdrAction, which records
// an NdrAction row and skips already-open tickets). Skipped:
//   - courier tracking shows the customer refused (same rule as the NDR tab),
//   - customer refused on our call (manual badge or AI),
//   - latest courier scan "Maximum attempts reached": Shipmozo closes those
//     tickets saying the courier won't attempt again (#3897),
//   - orders older than MAX_ORDER_AGE_DAYS,
//   - an AWB we raised a ticket for in the last RAISE_COOLDOWN_MS. Shipmozo
//     closes some tickets fast (e.g. "maximum attempts reached", #3897); this
//     keeps us from re-raising those every pass. At most one raise per AWB a
//     day, the same as staff pressing the button daily.
// Kill switch: Setting("zyvor:ndr_auto_raise_enabled") = "false" (mainDb).

const STORE = "zyvor" as const;
const ENABLED_KEY = "zyvor:ndr_auto_raise_enabled";
const MAX_ORDER_AGE_DAYS = 21;
const RAISE_COOLDOWN_MS = 24 * 3_600_000;
const BETWEEN_RAISES_MS = 1_000;

export interface AutoRaiseResult {
  ok: boolean;
  disabled?: boolean;
  checked: number;
  raised: string[];
  alreadyOpen: string[];
  failed: { order: string; error: string }[];
  skipped: Record<string, number>;
  error?: string;
}

export async function runNdrAutoRaise(): Promise<AutoRaiseResult> {
  const result: AutoRaiseResult = { ok: true, checked: 0, raised: [], alreadyOpen: [], failed: [], skipped: {} };
  const flag = await mainDb.setting.findUnique({ where: { key: ENABLED_KEY } });
  if (flag?.value === "false") return { ...result, disabled: true };

  const list = await listNdrOrders({ store: STORE, force: true });
  if (!list.ok) return { ...result, ok: false, error: `NDR list unavailable: ${list.error ?? "unknown error"}` };
  const skip = (why: string) => { result.skipped[why] = (result.skipped[why] ?? 0) + 1; };

  const minCreated = Date.now() - MAX_ORDER_AGE_DAYS * 86_400_000;
  const candidates = list.orders.filter((o) => {
    if (!o.order || !o.awb) return skip("no order/AWB"), false;
    if (o.ticketId) return skip("ticket open"), false;
    if (!o.orderCreatedAt || new Date(o.orderCreatedAt).getTime() < minCreated) return skip("too old"), false;
    if (o.ndrCallOutcome === "REFUSED_ON_CALL" || o.aiCall?.outcome === "refused") return skip("refused on call"), false;
    return true;
  });
  result.checked = list.orders.length;
  if (candidates.length === 0) return result;

  const recent = await getDb(STORE).ndrAction.findMany({
    where: { brand: STORE, action: "REATTEMPT", status: "TICKET_RAISED", awb: { in: candidates.map((o) => o.awb!) }, createdAt: { gte: new Date(Date.now() - RAISE_COOLDOWN_MS) } },
    select: { awb: true },
  });
  const raisedRecently = new Set(recent.map((r) => r.awb));
  const due = candidates.filter((o) => (raisedRecently.has(o.awb) ? (skip("raised in last 24h"), false) : true));
  if (due.length === 0) return result;

  const tracking = await fetchNdrTrackingBulk(STORE, due.map((o) => o.awb!));
  for (const o of due) {
    const t = tracking[o.awb!];
    if (!t?.ok) { result.failed.push({ order: o.order!, error: "courier tracking unavailable, not raised" }); continue; }
    if (t.refused) { skip("courier says refused"); continue; }
    // Shipmozo closes these unanswered: the courier makes no further attempt (#3897).
    if (/maximum attempts/i.test(t.latestScan?.status ?? t.currentStatus ?? "")) { skip("max attempts reached"); continue; }
    const r = await queueNdrAction({ store: STORE, orderId: o.order!, awb: o.awb!, action: "REATTEMPT" });
    if (!r.ok) result.failed.push({ order: o.order!, error: r.note });
    else if (r.alreadyOpen) result.alreadyOpen.push(o.order!);
    else result.raised.push(o.order!);
    await new Promise((res) => setTimeout(res, BETWEEN_RAISES_MS));
  }
  if (result.raised.length) console.log(`[ndr auto-raise] raised ${result.raised.length}: ${result.raised.join(" ")}`);
  return result;
}
