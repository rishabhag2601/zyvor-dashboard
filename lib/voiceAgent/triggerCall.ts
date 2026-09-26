import { getDb } from "@/lib/db";
import { VOICE_AGENT_BRAND, normalizeOrderName, parseItemNames, findOrder, deriveItemCategory, shortItemName, speakableCustomerName } from "./orders";
import { speakAmountDue } from "./format";
import { logVoiceAgentEvent } from "./log";

const SARVAM_OUTBOUND_BASE = "https://apps.sarvam.ai/api/outbounds/v1";

// The Sarvam-rented number the agent calls FROM — same one documented in
// CLAUDE.md's Sarvam platform status. Env override exists only in case the
// number ever changes without a code deploy; the fallback is the real,
// currently-configured number, not a placeholder.
const DEFAULT_AGENT_PHONE_NUMBER = "+918064260074";

export interface TriggerCallResult {
  ok: boolean;
  attemptId?: string;
  callAttempt?: 1 | 2;
  error?: string;
  // "agent_busy": the Plivo voice agent is at its concurrent-call cap
  // (MAX_CONCURRENT_CALLS) — nothing was dialled; retry shortly.
  // "agent_unavailable": the agent refused to dial because OpenAI is unusable
  // (credits / key — ~/voice-agent/openai_status.py). Bulk runs should stop.
  reason?: "agent_busy" | "agent_unavailable";
}

// India-only brand (see CLAUDE.md's Pincode/India Post references) — same
// last-10-digits trust already used by normPhone() (lib/voiceAgent/orders.ts)
// for matching, but here we need a real dialable E.164 number, not a
// comparison key.
function toE164India(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  const last10 = digits.slice(-10);
  return last10.length === 10 ? `+91${last10}` : null;
}

function webhookUrl(route: "sarvam-webhook" | "plivo-webhook", secret: string | undefined): string | null {
  if (!secret) return null;
  const base = (process.env.APP_URL ?? "https://tech.zyvor.fashion").replace(/\/+$/, "");
  return `${base}/api/voice-agent/${route}?secret=${encodeURIComponent(secret)}`;
}

// Which voice agent places the call. "sarvam" (Sarvam Instant Outbound) was
// the only option until 2026-09-24; "plivo" is our own Plivo + OpenAI
// Realtime agent (~/voice-agent, voice.zyvor.fashion). Switchable by env so
// rolling back is one line + restart, no code change.
export type VoiceAgentProvider = "sarvam" | "plivo";
export function getVoiceAgentProvider(): VoiceAgentProvider {
  return process.env.VOICE_AGENT_PROVIDER === "plivo" ? "plivo" : "sarvam";
}

// Triggers one real outbound call via Sarvam's Instant Outbound API for a
// Zyvor order, with real per-order variables pulled straight from zyvor.db —
// the reliable replacement for the manual-CSV campaign flow, which sent
// empty customer_name/order_id on a real test call and caused the agent to
// loop "are you still there?" until the customer hung up (see CLAUDE.md's
// Voice Agent section). call_attempt (1st vs 2nd) is derived from the same
// OrderCall state lib/voiceAgent/callOutcome.ts's escalation rule reads —
// never trust a caller-supplied attempt number.
//
// Not yet wired to any UI or cron — the dashboard's "Call to Confirm"
// button / New Orders bulk-call queue (next build phase, see CLAUDE.md TODO)
// is what will call this. Nothing in this codebase invokes it automatically.
export async function triggerZyvorCall(orderIdRaw: string): Promise<TriggerCallResult> {
  const provider = getVoiceAgentProvider();
  const apiKey = process.env.SARVAM_API_KEY;
  const orgId = process.env.SARVAM_ORG_ID;
  const workspaceId = process.env.SARVAM_WORKSPACE_ID;
  const appId = process.env.SARVAM_APP_ID;
  const appVersion = process.env.SARVAM_APP_VERSION;
  const connectionId = process.env.SARVAM_CONNECTION_ID;
  const agentUrl = (process.env.VOICE_AGENT_URL ?? "").replace(/\/+$/, "");
  const agentSecret = process.env.VOICE_AGENT_START_SECRET;
  if (provider === "sarvam" && (!apiKey || !orgId || !workspaceId || !appId || !appVersion || !connectionId)) {
    return {
      ok: false,
      error: "Sarvam Instant Outbound not fully configured — missing one of SARVAM_API_KEY/SARVAM_ORG_ID/SARVAM_WORKSPACE_ID/SARVAM_APP_ID/SARVAM_APP_VERSION/SARVAM_CONNECTION_ID",
    };
  }
  if (provider === "plivo" && (!agentUrl || !agentSecret)) {
    return { ok: false, error: "Plivo voice agent not configured — missing VOICE_AGENT_URL or VOICE_AGENT_START_SECRET" };
  }
  const wUrl = provider === "plivo"
    ? webhookUrl("plivo-webhook", process.env.VOICE_AGENT_WEBHOOK_SECRET)
    : webhookUrl("sarvam-webhook", process.env.SARVAM_WEBHOOK_SECRET);
  if (!wUrl) {
    return {
      ok: false,
      error: `${provider === "plivo" ? "VOICE_AGENT_WEBHOOK_SECRET" : "SARVAM_WEBHOOK_SECRET"} not set — refusing to trigger a call with no securely-authenticated way to receive its result`,
    };
  }

  const db = getDb(VOICE_AGENT_BRAND);
  // findOrder (not a bare Order query) so the Shipment join comes for free —
  // cod_amount below needs shipment.paymentType/codAmount, same fields
  // order-lookup's response reads. No phone passed: this is a
  // dashboard-triggered call, not a customer-supplied lookup, so there's no
  // caller identity to verify against.
  const result = await findOrder(orderIdRaw);
  if (result.status !== "ok") return { ok: false, error: `No order found: ${normalizeOrderName(orderIdRaw)}` };
  const { order, shipment } = result;
  const name = order.name;
  if (!order.phone) return { ok: false, error: `Order ${name} has no phone number on file` };
  const userPhone = toE164India(order.phone);
  if (!userPhone) return { ok: false, error: `Order ${name}'s phone number ("${order.phone}") doesn't resolve to a valid 10-digit number` };

  const [call1, call2] = await Promise.all([
    db.orderCall.findUnique({ where: { brand_orderName_callNumber: { brand: VOICE_AGENT_BRAND, orderName: name, callNumber: 1 } } }),
    db.orderCall.findUnique({ where: { brand_orderName_callNumber: { brand: VOICE_AGENT_BRAND, orderName: name, callNumber: 2 } } }),
  ]);
  const callAttempt: 1 | 2 | null = !call1 ? 1 : !call2 ? 2 : null;
  if (!callAttempt) {
    return { ok: false, error: `Order ${name} already has both call slots filled (1st + 2nd) — not placing a 3rd automated call` };
  }

  const items = parseItemNames(order.lineItems);
  const itemName = items[0]?.title ?? "your order";
  // Passed as a call-start variable, not left for the agent to fetch via
  // order_lookup mid-call — see CLAUDE.md's "Wrong-amount-spoken incident"
  // entry: the agent hallucinated a wrong COD amount even when order_lookup
  // returned the correct one, so the fix is to hand it the real figure from
  // turn 0 instead of relying on it reading a tool result correctly.
  const codAmount = speakAmountDue(shipment?.paymentType ?? null, shipment?.codAmount ?? null);
  // Casual re-mention word ("bracelet"/"ring"/...) for when a customer
  // forgets which item this call is about mid-conversation — see
  // deriveItemCategory's own comment (lib/voiceAgent/orders.ts) for how the
  // category is picked out of the title.
  const itemCategory = deriveItemCategory(itemName);
  const agentVariables = {
    customer_name: speakableCustomerName(order.customerName),
    order_id: order.name,
    item_name: itemName,
    item_category: itemCategory,
    cod_amount: codAmount,
  };

  if (provider === "plivo") {
    // delivery_state only goes to our own agent (likely-language hint, see
    // ~/voice-agent/language.py) — Sarvam 422s on any variable its console
    // doesn't declare, as happened with cod_amount.
    // item_short_name is the spoken product name (shortItemName). Plivo only,
    // same reason as delivery_state.
    const plivoVariables = {
      ...agentVariables,
      item_short_name: shortItemName(itemName),
      ...(shipment?.consigneeState ? { delivery_state: shipment.consigneeState } : {}),
    };
    return triggerViaPlivoAgent(agentUrl, agentSecret!, wUrl, order.name, userPhone, callAttempt, plivoVariables);
  }

  const res = await fetch(
    `${SARVAM_OUTBOUND_BASE}/orgs/${encodeURIComponent(orgId!)}/workspaces/${encodeURIComponent(workspaceId!)}/outbounds`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": apiKey! },
      body: JSON.stringify({
        app_config: {
          app_id: appId!,
          app_version: Number(appVersion),
          connection_config: {
            connection_id: connectionId!,
            agent_phone_number: process.env.SARVAM_AGENT_PHONE_NUMBER ?? DEFAULT_AGENT_PHONE_NUMBER,
          },
          agent_variables: agentVariables,
        },
        user_config: { user_phone_number: userPhone },
        webhook_config: { url: wUrl, metadata: { order_id: order.name, call_attempt: callAttempt } },
      }),
    }
  );

  const text = await res.text();
  let json: { attempt_id?: string; detail?: unknown } | null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }

  const ok = res.ok && !!json?.attempt_id;
  // Previously this function had NO audit trail at all — the only way to
  // check what agent_variables (esp. cod_amount) a real trigger actually
  // sent was a throwaway debug log, deleted after use (see CLAUDE.md's
  // "Mitigation attempt" entry). Logging it for real here closes that gap
  // the same way order-lookup/product-search's responseJson logging did.
  void logVoiceAgentEvent({
    endpoint: "trigger-call", orderId: order.name, phone: userPhone,
    callNumber: callAttempt, requestJson: agentVariables, responseJson: json ?? text.slice(0, 500),
    resultOk: ok, errorNote: ok ? null : `Sarvam ${res.status}`,
  });

  if (!ok) {
    return {
      ok: false,
      error: `Sarvam Instant Outbound returned ${res.status}: ${json ? JSON.stringify(json) : text.slice(0, 300)}`,
    };
  }

  return { ok: true, attemptId: json!.attempt_id, callAttempt };
}


// Places the call through our own Plivo + OpenAI agent's /start. Same order
// variables as the Sarvam path. The returned call_uuid (Plivo's
// request_uuid) is the attempt id: the agent echoes it back as attempt_id on
// plivo-webhook, which is how recordCallResult matches the result to the
// AI Calling dial.
async function triggerViaPlivoAgent(
  agentUrl: string,
  agentSecret: string,
  wUrl: string,
  orderName: string,
  userPhone: string,
  callAttempt: 1 | 2,
  agentVariables: Record<string, string>,
): Promise<TriggerCallResult> {
  let status = 0;
  let json: { call_uuid?: string; detail?: unknown } | null = null;
  let text = "";
  try {
    const res = await fetch(`${agentUrl}/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Agent-Secret": agentSecret },
      body: JSON.stringify({
        phone_number: userPhone,
        ...agentVariables,
        webhook_url: wUrl,
        metadata: { order_id: orderName, call_attempt: callAttempt },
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
    endpoint: "trigger-call", orderId: orderName, phone: userPhone,
    callNumber: callAttempt, requestJson: { provider: "plivo", ...agentVariables }, responseJson: json ?? text.slice(0, 500),
    resultOk: ok, errorNote: ok ? null : `Plivo agent ${status || "unreachable"}`,
  });

  if (!ok) {
    if (status === 429) return { ok: false, reason: "agent_busy", error: "Voice agent is at its concurrent-call limit — retry shortly" };
    if (status === 503) return { ok: false, reason: "agent_unavailable", error: "AI calls are paused: the voice agent reports the OpenAI account is unavailable (out of credits or a bad key). Nothing was dialed." };
    return { ok: false, error: `Plivo voice agent /start returned ${status || "no response"}: ${json ? JSON.stringify(json) : text.slice(0, 300)}` };
  }
  return { ok: true, attemptId: json!.call_uuid, callAttempt };
}
