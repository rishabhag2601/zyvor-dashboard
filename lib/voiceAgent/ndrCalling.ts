import { getDb } from "@/lib/db";
import { dbWriteBlocked, writeWithRetry, DB_UNAVAILABLE_ERROR } from "./dbGuard";
import {
  listNdrOrders,
  fetchNdrTrackingBulk,
  setNdrCallOutcome,
  sendTicketComment,
  raiseReattemptTicket,
} from "@/app/api/shipmozo/ndr";
import { smGet, smOk, V1_PRIORITY } from "@/app/api/shipmozo/client";
import { VOICE_AGENT_BRAND, findOrder, parseItemNames, deriveItemCategory, shortItemName, speakableCustomerName, normalizeOrderName } from "./orders";
import { speakAmountDue } from "./format";
import { logVoiceAgentEvent } from "./log";
import { checkReattempt } from "./reattemptCheck";
import { transcriptConfirmsRefusal } from "./refuseCheck";
import { transcriptForChecks, connectedButNotReached } from "./checkTranscript";

// AI re-delivery calls for NDR orders (added 2026-09-24). The NDR tab's
// per-row "AI Call" button and its "Call All" loop both come through
// triggerNdrCall(); our Plivo + OpenAI voice agent (~/voice-agent, "ndr"
// mode, see its ndr.py) calls the customer with the courier's own NDR reason,
// agrees a re-delivery day/time, and POSTs the result to plivo-webhook, which
// hands NDR results (metadata.kind === "ndr") to applyNdrCallResult() below.
//
// Zyvor-only, like the rest of the voice agent. NDR calls always go through
// the Plivo agent regardless of VOICE_AGENT_PROVIDER — Sarvam has no NDR
// mode. VoiceAgentLog rows use their own endpoint names (ndr-trigger-call /
// ndr-call-webhook), deliberately NOT in CALL_RESULT_ENDPOINTS: those are
// read back by the COD-confirmation cancel-escalation rule, and an NDR
// call's outcome must never be mistaken for a COD confirmation call's.

const STORE = VOICE_AGENT_BRAND;

// A call still marked CALLING after this long is assumed to have lost its
// result (agent restart etc.) and may be placed again.
const CALLING_STALE_MS = 10 * 60_000;

// How far ahead an agreed re-delivery date is accepted as-is on the ticket.
const MAX_REATTEMPT_DAYS_AHEAD = 7;

export interface TriggerNdrCallResult {
  ok: boolean;
  attemptId?: string;
  error?: string;
  // Machine-readable refusal, so Call All can skip without treating it as a failure.
  reason?: "not_configured" | "not_in_ndr_list" | "courier_refused" | "max_attempts" | "already_calling" | "no_phone" | "agent_error" | "agent_busy" | "agent_unavailable" | "db_unavailable";
}

function toE164India(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  const last10 = digits.slice(-10);
  return last10.length === 10 ? `+91${last10}` : null;
}

// Date strings in IST, for the agent (so "kal" becomes a real date) and for
// the ticket comment.
function istDateParts(offsetDays: number): { iso: string; spoken: string } {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  const iso = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const spoken = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(d);
  return { iso, spoken };
}

function formatTicketDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d, 12));
  return new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(date);
}

// Accept only a real YYYY-MM-DD between today and MAX_REATTEMPT_DAYS_AHEAD.
function validReattemptDate(raw: string | undefined | null): string | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const today = istDateParts(0).iso;
  const latest = istDateParts(MAX_REATTEMPT_DAYS_AHEAD).iso;
  return raw >= today && raw <= latest ? raw : null;
}

export interface TriggerNdrCallOptions {
  // Call All: don't dial orders the courier already reports as refused, or
  // as out of delivery attempts.
  skipCourierRefused?: boolean;
  // Testing only — not exposed by any route. Dial this number instead of the
  // customer's, and/or run the result as a dry run: nothing is posted to the
  // Shipmozo ticket and the NdrCall badge is left alone; ticketAction says
  // what would have been posted.
  dialPhoneOverride?: string;
  dryRun?: boolean;
}

// Courier reasons that mean "the address itself is incomplete/incorrect" —
// only these calls read back and verify the address on file before agreeing
// a re-delivery slot (per the store owner, 2026-09-24). Everything else —
// incl. "NO SUCH CONSIGNEE AT THE GIVEN ADDRESS", which originally matched
// here too — uses the standard re-delivery confirmation flow. Seen live:
// "CONSIGNEE'S ADDRESS INCOMPLETE/INCORRECT".
const ADDRESS_ISSUE_RE = /address\W*(?:is\W*)?(?:incomplete|incorrect|insufficient|wrong)|(?:incomplete|incorrect|insufficient|wrong)\W*address/i;
export function isAddressIssue(reason: string | null | undefined): boolean {
  return !!reason && ADDRESS_ISSUE_RE.test(reason);
}

interface SmOrderAddress {
  shipping_address?: string | null;
  shipping_address2?: string | null;
  shipping_city?: string | null;
  shipping_state?: string | null;
  shipping_zipcode?: string | null;
}

function squash(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

// The delivery address on file, live from Shipmozo's v1 get-order-detail
// (our Shipment rows only carry pincode/city/state — street lines are never
// synced). Line 2 and city/state are appended only when line 1 doesn't
// already contain them (Zyvor's orders often repeat them). Returns null if
// Shipmozo can't be reached or has no address, so the call falls back to the
// normal NDR flow instead of reading out nothing.
async function fetchDeliveryAddress(shipmozoOrderId: string | null): Promise<{ address: string; pincode: string | null } | null> {
  if (!shipmozoOrderId) return null;
  try {
    const res = await smGet<SmOrderAddress | SmOrderAddress[]>(`/get-order-detail/${encodeURIComponent(shipmozoOrderId)}`, STORE, V1_PRIORITY.HIGH);
    if (!smOk(res)) return null;
    const d = Array.isArray(res.data) ? res.data[0] : res.data;
    const line1 = d?.shipping_address?.trim() ?? "";
    if (!line1) return null;
    const parts = [line1];
    for (const extra of [d?.shipping_address2, d?.shipping_city, d?.shipping_state]) {
      const e = extra?.trim();
      if (e && !squash(parts.join(" ")).includes(squash(e))) parts.push(e);
    }
    return { address: parts.join(", "), pincode: d?.shipping_zipcode?.trim() || null };
  } catch {
    return null;
  }
}

export async function triggerNdrCall(orderNameRaw: string, opts: TriggerNdrCallOptions = {}): Promise<TriggerNdrCallResult> {
  const agentUrl = (process.env.VOICE_AGENT_URL ?? "").replace(/\/+$/, "");
  const agentSecret = process.env.VOICE_AGENT_START_SECRET;
  const webhookSecret = process.env.VOICE_AGENT_WEBHOOK_SECRET;
  if (!agentUrl || !agentSecret || !webhookSecret) {
    return { ok: false, reason: "not_configured", error: "Voice agent not configured — need VOICE_AGENT_URL, VOICE_AGENT_START_SECRET, VOICE_AGENT_WEBHOOK_SECRET" };
  }
  const orderName = normalizeOrderName(orderNameRaw);
  const db = getDb(STORE);

  const existing = await db.ndrAiCall.findUnique({ where: { brand_orderName: { brand: STORE, orderName } } });
  if (existing?.status === "CALLING" && existing.lastCalledAt && Date.now() - existing.lastCalledAt.getTime() < CALLING_STALE_MS) {
    return { ok: false, reason: "already_calling", error: `${orderName} is already on a call` };
  }

  // The NDR row itself (AWB, courier, open ticket) comes from the same
  // panel list the NDR tab shows — an order that isn't in it isn't an NDR.
  const list = await listNdrOrders({ store: STORE });
  if (!list.ok) return { ok: false, reason: "agent_error", error: `NDR list unavailable: ${list.error ?? "unknown error"}` };
  const ndr = list.orders.find((o) => o.order === orderName);
  if (!ndr) return { ok: false, reason: "not_in_ndr_list", error: `${orderName} is not in the current NDR list` };

  const tracking = ndr.awb ? (await fetchNdrTrackingBulk(STORE, [ndr.awb]))[ndr.awb] : undefined;
  if (opts.skipCourierRefused && tracking?.ok && tracking.refused) {
    return { ok: false, reason: "courier_refused", error: `Courier tracking shows ${orderName} was refused by the customer` };
  }
  const ndrReason = (tracking?.ok && (tracking.latestScan?.status || tracking.currentStatus)) || "delivery could not be completed";
  // Call All / scheduled calls: the courier makes no more attempts once it
  // reports this, and Shipmozo closes reattempt tickets for it (#3897), so an
  // agreed re-delivery can't happen. The per-row button still calls.
  if (opts.skipCourierRefused && /maximum attempts/i.test(ndrReason)) {
    return { ok: false, reason: "max_attempts", error: `Courier reports maximum delivery attempts reached for ${orderName} — no further re-delivery possible` };
  }

  const found = await findOrder(orderName);
  if (found.status !== "ok") return { ok: false, reason: "not_in_ndr_list", error: `No local order data for ${orderName}` };
  const { order, shipment } = found;
  const phone = opts.dialPhoneOverride ? toE164India(opts.dialPhoneOverride) : order.phone ? toE164India(order.phone) : null;
  if (!phone) return { ok: false, reason: "no_phone", error: `${orderName} has no valid phone number` };

  const itemName = parseItemNames(order.lineItems)[0]?.title ?? "your order";
  const addressIssue = isAddressIssue(ndrReason);
  const onFile = addressIssue ? await fetchDeliveryAddress(ndr.shipmozoId) : null;
  const today = istDateParts(0);
  const tomorrow = istDateParts(1);
  const base = (process.env.APP_URL ?? "https://tech.zyvor.fashion").replace(/\/+$/, "");
  const variables = {
    mode: "ndr",
    customer_name: speakableCustomerName(order.customerName),
    order_id: order.name,
    item_name: itemName,
    item_category: deriveItemCategory(itemName),
    item_short_name: shortItemName(itemName),
    cod_amount: speakAmountDue(shipment?.paymentType ?? null, shipment?.codAmount ?? null),
    courier: ndr.courier ?? "the courier",
    ndr_reason: ndrReason,
    today: today.spoken,
    tomorrow: tomorrow.spoken,
    // Likely-language hint for the agent (~/voice-agent/language.py); the call still opens in Hindi.
    ...(shipment?.consigneeState ? { delivery_state: shipment.consigneeState } : {}),
    ...(onFile ? { address_issue: "yes", delivery_address: onFile.address, delivery_pincode: onFile.pincode ?? "" } : {}),
  };

  // Never dial when the call cannot be recorded (see dbGuard.ts).
  const blocked = await dbWriteBlocked(db, "NdrAiCall");
  if (blocked) {
    console.error(`[ndr-call] ${orderName}: not dialled, zyvor.db not writable: ${blocked}`);
    return { ok: false, reason: "db_unavailable", error: DB_UNAVAILABLE_ERROR };
  }

  let status = 0;
  let json: { call_uuid?: string } | null = null;
  let text = "";
  try {
    const res = await fetch(`${agentUrl}/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Agent-Secret": agentSecret },
      body: JSON.stringify({
        phone_number: phone,
        ...variables,
        webhook_url: `${base}/api/voice-agent/plivo-webhook?secret=${encodeURIComponent(webhookSecret)}`,
        metadata: { kind: "ndr", order_id: order.name, awb: ndr.awb, ticket_id: ndr.ticketId, ...(opts.dryRun ? { dry_run: true } : {}) },
      }),
    });
    status = res.status;
    text = await res.text();
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  } catch (e) {
    text = e instanceof Error ? e.message : String(e);
  }

  const ok = status >= 200 && status < 300 && !!json?.call_uuid && json.call_uuid !== "unknown";
  void logVoiceAgentEvent({
    endpoint: "ndr-trigger-call", orderId: order.name, phone,
    requestJson: variables, responseJson: json ?? text.slice(0, 500),
    resultOk: ok, errorNote: ok ? null : `Plivo agent ${status || "unreachable"}`,
  });
  if (!ok && status === 429) {
    // At the voice agent's concurrent-call cap — nothing dialled, nothing to record.
    return { ok: false, reason: "agent_busy", error: "Voice agent is at its concurrent-call limit — retry shortly" };
  }
  if (!ok && status === 503) {
    // Agent refused to dial: OpenAI unusable (credits / key). Nothing dialled.
    return { ok: false, reason: "agent_unavailable", error: "AI calls are paused: the voice agent reports the OpenAI account is unavailable (out of credits or a bad key). Nothing was dialed." };
  }
  if (!ok) {
    await db.ndrAiCall.upsert({
      where: { brand_orderName: { brand: STORE, orderName: order.name } },
      create: { brand: STORE, orderName: order.name, awb: ndr.awb, status: "FAILED", summary: `Call could not be placed: ${text.slice(0, 200)}` },
      update: { status: "FAILED", summary: `Call could not be placed: ${text.slice(0, 200)}` },
    });
    return { ok: false, reason: "agent_error", error: `Voice agent /start returned ${status || "no response"}: ${text.slice(0, 300)}` };
  }

  // A fresh call clears the previous call's result fields, so the row never
  // shows an old slot next to a new CALLING status.
  const fresh = {
    status: "CALLING", outcome: null, summary: null, preferredDate: null, preferredTime: null, addressNote: null,
    alternatePhone: null, ticketAction: null, addressStatus: null, correctedAddress: null,
    deliveryAddress: onFile ? [onFile.address, onFile.pincode].filter(Boolean).join(" - ") : null,
  };
  try {
    await writeWithRetry(() => db.ndrAiCall.upsert({
      where: { brand_orderName: { brand: STORE, orderName: order.name } },
      create: { brand: STORE, orderName: order.name, awb: ndr.awb, attempts: 1, lastAttemptId: json!.call_uuid, lastCalledAt: new Date(), ...fresh },
      update: { awb: ndr.awb, attempts: { increment: 1 }, lastAttemptId: json!.call_uuid, lastCalledAt: new Date(), ...fresh },
    }));
  } catch (err) {
    // The call is already ringing; its result will be rejected as stale.
    // Stop the Call All run rather than dial more customers.
    console.error(`[ndr-call] ${orderName}: dialled (${json!.call_uuid}) but the dial could not be recorded: ${err instanceof Error ? err.message : String(err)}`);
    return { ok: false, reason: "db_unavailable", error: `${orderName} was dialled but the call could not be recorded (database busy or locked). Its result will not be saved; check the Telegram recording.` };
  }
  return { ok: true, attemptId: json!.call_uuid };
}

export interface NdrCallWebhookBody {
  attempt_id?: string;
  call_uuid?: string | null;
  status?: string;
  outcome?: string | null;
  summary?: string | null;
  transcript?: { role?: string; text?: string }[] | null;
  note?: string | null;
  customer_audio_transcript?: string | null; // one-pass re-transcription of the customer's side
  details?: {
    preferred_date?: string; preferred_time?: string; address_note?: string; alternate_phone?: string;
    address_status?: string; corrected_address?: string;
  } | null;
  metadata?: { kind?: string; order_id?: string; awb?: string | null; ticket_id?: string | null; dry_run?: boolean } | null;
}

const NDR_AGENT_OUTCOMES = new Set(["reattempt", "refused", "unclear", "wrong_person"]);

// Comment for the courier on the Shipmozo reattempt ticket — plain facts the
// courier can act on, no internal notes.
function buildTicketComment(details: {
  date: string | null; time: string | null; addressNote: string | null; altPhone: string | null;
  addressStatus: string | null; correctedAddress: string | null; addressOnFile: string | null;
}): string {
  const on = formatTicketDate(istDateParts(0).iso);
  const lines: string[] = [];
  if (details.addressStatus === "corrected" && details.correctedAddress) {
    lines.push(`Customer contacted by phone on ${on} and confirmed re-delivery.`);
    lines.push(`Updated delivery address given and confirmed by the customer: ${details.correctedAddress}.`);
    lines.push("Please update the delivery address before re-attempting.");
  } else if (details.addressStatus === "confirmed" && details.addressOnFile) {
    lines.push(`Customer contacted by phone on ${on} and confirmed re-delivery.`);
    lines.push(`Customer confirmed the address on file is correct: ${details.addressOnFile}.`);
  } else {
    lines.push(`Customer contacted by phone on ${on} and confirmed re-delivery at the same address.`);
  }
  const when = [details.date ? formatTicketDate(details.date) : null, details.time].filter(Boolean).join(", ");
  if (when) lines.push(`Preferred delivery: ${when}.`);
  if (details.addressNote) lines.push(`Landmark / address note: ${details.addressNote}.`);
  if (details.altPhone) lines.push(`Alternate contact number: ${details.altPhone}.`);
  lines.push("Please call the customer before attempting delivery.");
  return lines.join("\n");
}

// Posts the agreed re-delivery on the shipment's reattempt ticket: comment on
// the open ticket if there is one, otherwise raise a new reattempt ticket
// with the same text. Returns a short note of what happened, for the NDR row.
async function postReattemptToTicket(orderName: string, awb: string | null, ticketId: string | null, comment: string): Promise<string> {
  if (ticketId) {
    const sent = await sendTicketComment({ ticketId, comment });
    return sent.ok ? `Comment posted on ticket ${ticketId}` : `Ticket comment failed: ${sent.message}`;
  }
  const raised = await raiseReattemptTicket({ store: STORE, awb, comment });
  if (!raised.ok) return `Could not raise reattempt ticket: ${raised.error ?? "unknown error"}`;
  if (!raised.alreadyOpen) return "Reattempt ticket raised with the agreed slot";
  // A ticket appeared since the call was placed — find its numeric id (the
  // one the comment endpoint needs) from a fresh NDR list and comment on it.
  const list = await listNdrOrders({ store: STORE, force: true });
  const fresh = list.orders.find((o) => o.order === orderName)?.ticketId ?? null;
  if (!fresh) return "A reattempt ticket is already open but its id wasn't found — comment not posted";
  const sent = await sendTicketComment({ ticketId: fresh, comment });
  return sent.ok ? `Comment posted on ticket ${fresh}` : `Ticket comment failed: ${sent.message}`;
}

export async function applyNdrCallResult(body: NdrCallWebhookBody): Promise<{ httpStatus: number; json: Record<string, unknown> }> {
  const orderName = typeof body.metadata?.order_id === "string" ? body.metadata.order_id : "";
  const callUuid = typeof body.call_uuid === "string" ? body.call_uuid : null;
  const transcript = Array.isArray(body.transcript) && body.transcript.length > 0
    ? body.transcript.map((t) => `${t.role ?? "?"}: ${t.text ?? ""}`).join("\n")
    : null;
  const summary = typeof body.summary === "string" && body.summary ? body.summary : null;

  if (!orderName) {
    void logVoiceAgentEvent({ endpoint: "ndr-call-webhook", orderId: null, interactionId: callUuid, requestJson: body, resultOk: false, errorNote: "metadata.order_id missing" });
    return { httpStatus: 400, json: { ok: false, error: "metadata.order_id is required" } };
  }

  const db = getDb(STORE);
  const row = await db.ndrAiCall.findUnique({ where: { brand_orderName: { brand: STORE, orderName } } });
  // Only the order's latest dial may write its result — a late report from
  // an older call must not overwrite a newer one.
  if (!row || !body.attempt_id || row.lastAttemptId !== body.attempt_id) {
    void logVoiceAgentEvent({
      endpoint: "ndr-call-webhook", orderId: orderName, interactionId: callUuid, summary, transcript, requestJson: body,
      resultOk: false, errorNote: "attempt_id does not match the order's latest NDR call — ignored",
    });
    return { httpStatus: 200, json: { ok: false, reason: "stale_attempt" } };
  }

  const connected = body.status === "connected";
  const rawOutcome = typeof body.outcome === "string" ? body.outcome.trim().toLowerCase() : "";
  let outcome = connected ? (NDR_AGENT_OUTCOMES.has(rawOutcome) ? rawOutcome : "unclear") : "not_reachable";
  // Voicemail / no reply after the greeting → not reached (see checkTranscript.ts).
  if (connected && outcome === "unclear" && connectedButNotReached(transcript, body.customer_audio_transcript, body.note)) {
    outcome = "not_reachable";
  }
  const noteParts: string[] = [];
  if (body.note) noteParts.push(body.note);
  if (connected && !NDR_AGENT_OUTCOMES.has(rawOutcome)) noteParts.push(`unrecognized outcome "${rawOutcome || "(missing)"}" — recorded as unclear`);

  const d = body.details ?? {};
  const preferredDate = validReattemptDate(d.preferred_date);
  if (d.preferred_date && !preferredDate) noteParts.push(`preferred_date "${d.preferred_date}" rejected (not a date within ${MAX_REATTEMPT_DAYS_AHEAD} days)`);
  const preferredTime = d.preferred_time?.trim() || null;
  const addressNote = d.address_note?.trim() || null;
  const alternatePhone = d.alternate_phone?.trim() || null;
  const addressStatus = d.address_status === "confirmed" || d.address_status === "corrected" ? d.address_status : null;
  const correctedAddress = addressStatus === "corrected" ? d.corrected_address?.trim() || null : null;
  if (addressStatus === "corrected" && !correctedAddress) noteParts.push("address_status corrected but no corrected_address given");
  if (row.deliveryAddress && outcome === "reattempt" && !addressStatus) noteParts.push("address-problem call ended without an address confirmation");
  const comment = buildTicketComment({
    date: preferredDate, time: preferredTime, addressNote, altPhone: alternatePhone,
    addressStatus, correctedAddress, addressOnFile: row.deliveryAddress,
  });

  const dryRun = body.metadata?.dry_run === true;
  // A "reattempt" is only acted on if a separate transcript check agrees the
  // customer accepted a re-delivery, and named or accepted the recorded day
  // and time (#3225, #3344, #2808 — see reattemptCheck.ts). No agreement =>
  // recorded as unclear. Day/time not confirmed => nothing posted, staff
  // confirm with the customer.
  let blockedAction: string | null = null;
  if (outcome === "reattempt") {
    const check = await checkReattempt(transcriptForChecks(transcript, body.customer_audio_transcript), { date: preferredDate, time: preferredTime }, istDateParts(0).iso);
    const failed = [check.agreed, check.date, check.time].filter((c) => c && !c.confirmed);
    for (const c of failed) noteParts.push(c!.note);
    if (!check.agreed.confirmed) {
      outcome = "unclear";
      blockedAction = "Nothing posted — the transcript doesn't show the customer clearly agreeing to a re-delivery. Please call the customer.";
    } else if (failed.length) {
      const what = [
        check.date && !check.date.confirmed ? `day (${formatTicketDate(preferredDate!)})` : null,
        check.time && !check.time.confirmed ? `time ("${preferredTime}")` : null,
      ].filter(Boolean).join(" and ");
      blockedAction = `Nothing posted — the recorded ${what} doesn't match what the customer said on the call. Please confirm with the customer.`;
    }
  }
  // A "refused" is only recorded if a separate transcript check agrees the
  // customer clearly didn't want the order (#3568 — see refuseCheck.ts).
  if (outcome === "refused") {
    const check = await transcriptConfirmsRefusal(transcriptForChecks(transcript, body.customer_audio_transcript));
    noteParts.push(check.note);
    if (!check.confirmed) {
      outcome = "unclear";
      blockedAction = "Nothing posted — the agent recorded a refusal, but the transcript doesn't show the customer clearly refusing. Please call the customer.";
    }
  }
  let ticketAction: string;
  if (blockedAction) {
    ticketAction = `${dryRun ? "DRY RUN — " : ""}${blockedAction}`;
  } else if (dryRun) {
    ticketAction = outcome === "reattempt"
      ? `DRY RUN — would post on ${body.metadata?.ticket_id ? `ticket ${body.metadata.ticket_id}` : "a new reattempt ticket"}:\n${comment}`
      : "DRY RUN — nothing would be posted";
  } else if (outcome === "reattempt") {
    ticketAction = await postReattemptToTicket(
      orderName,
      row.awb ?? body.metadata?.awb ?? null,
      body.metadata?.ticket_id ?? null,
      comment,
    );
    await setNdrCallOutcome({ store: STORE, orderName, outcome: "CALL_CONFIRMED" });
  } else if (outcome === "refused") {
    ticketAction = "Nothing posted — customer refused the order";
    await setNdrCallOutcome({ store: STORE, orderName, outcome: "REFUSED_ON_CALL" });
  } else if (outcome === "not_reachable") {
    ticketAction = "Nothing posted — call not answered";
    await setNdrCallOutcome({ store: STORE, orderName, outcome: "NOT_REACHABLE" });
  } else {
    // unclear / wrong_person: no customer decision, so nothing goes to the
    // courier and the manual NDR Call badge is left for staff.
    ticketAction = "Nothing posted — no re-delivery agreed";
    if (outcome === "wrong_person") noteParts.push("wrong person / number");
  }

  await db.ndrAiCall.update({
    where: { id: row.id },
    data: { status: "DONE", outcome, summary, preferredDate, preferredTime, addressNote, alternatePhone, addressStatus, correctedAddress, ticketAction },
  });

  void logVoiceAgentEvent({
    endpoint: "ndr-call-webhook", orderId: orderName, outcome, callNumber: row.attempts, summary, transcript,
    interactionId: callUuid, requestJson: body, responseJson: { ticketAction },
    resultOk: true, errorNote: noteParts.length ? noteParts.join("; ") : null,
  });

  return { httpStatus: 200, json: { ok: true, order_id: orderName, ndr: true, outcome, ticket_action: ticketAction } };
}
