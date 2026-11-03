// Deterministic tool router — replaces model-driven tool_use selection.
// Why: the reply-writing LLM now runs over claude.ai's consumer web UI (no
// ANTHROPIC_API_KEY credit; see project memory), which has no structured
// tool-calling protocol — it only takes text in, gives text out. So instead of
// asking the model which tool to call, this code decides deterministically
// (regex/keyword match) and calls the same tools.ts functions directly. The
// LLM's only job is to phrase a reply from data that's already been fetched.
import type { StoreId } from "../../../lib/stores";
import {
  toolGetOrder,
  toolGetLiveShipmentStatus,
  toolGetRemittanceStatus,
  toolSearchOrders,
  toolGetOrderTimeline,
} from "./tools";

export interface RoutedCall {
  tool: string;
  input: Record<string, unknown>;
  result: unknown;
}

function extractIdentifiers(message: string): string[] {
  const ids = new Set<string>();
  for (const m of message.matchAll(/(?:#|\bZYV-)\d{2,7}\b/gi)) ids.add(m[0].toUpperCase());
  for (const m of message.matchAll(/\b\d{8,15}\b/g)) ids.add(m[0]);
  for (const m of message.matchAll(/\b\d{3,8}[A-Za-z]{1,4}\d{2,6}\b/g)) ids.add(m[0]);
  return [...ids].slice(0, 3); // cap — avoid runaway fan-out on a message with many numbers
}

function statusFromMessage(lower: string): string | undefined {
  const m = lower.match(/\b(rto|delivered|in[- ]?transit|out[- ]?for[- ]?delivery|undelivered|cancelled|canceled|pending|pickup[- ]?scheduled|picked[- ]?up)\b/);
  if (!m) return undefined;
  return m[1].replace(/[- ]+/g, "_").replace("canceled", "cancelled");
}

function dateRangeFromMessage(lower: string): { dateFrom?: string; dateTo?: string } {
  const now = new Date();
  const toISO = (d: Date) => d.toISOString().slice(0, 10);
  if (/\btoday\b/.test(lower)) {
    return { dateFrom: toISO(now), dateTo: toISO(now) };
  }
  if (/\bthis week\b/.test(lower)) {
    const day = now.getDay(); // 0=Sun
    const mondayOffset = day === 0 ? 6 : day - 1;
    const monday = new Date(now);
    monday.setDate(now.getDate() - mondayOffset);
    return { dateFrom: toISO(monday), dateTo: toISO(now) };
  }
  if (/\bthis month\b/.test(lower)) {
    const first = new Date(now.getFullYear(), now.getMonth(), 1);
    return { dateFrom: toISO(first), dateTo: toISO(now) };
  }
  return {};
}

export async function routeMessage(message: string, brand: StoreId): Promise<RoutedCall[]> {
  const lower = message.toLowerCase();
  const calls: RoutedCall[] = [];

  const wantsList = /\b(show me|list( all| the)?|how many)\b/.test(lower) && /\b(orders?|shipments?)\b/.test(lower);
  if (wantsList) {
    const status = statusFromMessage(lower);
    const { dateFrom, dateTo } = dateRangeFromMessage(lower);
    const input = { status, dateFrom, dateTo };
    const result = await toolSearchOrders(input, brand);
    calls.push({ tool: "searchOrders", input, result });
    return calls;
  }

  const ids = extractIdentifiers(message);
  if (ids.length === 0) return calls;

  const wantsRemittance = /\b(remittance|payout|cod payment|cod status|settle(d|ment)?)\b/.test(lower);
  const wantsTimeline = /\b(timeline|history|scan|checkpoint|been to|where has|tracking history)\b/.test(lower);
  const wantsLiveStatus = /\b(status|track|where is|deliver|current)\b/.test(lower);

  for (const id of ids) {
    // getOrder resolves ANY identifier shape (AWB, order name, Shipmozo order
    // id) — always call it first so downstream tools have a real AWB to use.
    const orderResult = await toolGetOrder(id, brand);
    calls.push({ tool: "getOrder", input: { query: id }, result: orderResult });

    const awb = (orderResult as { awb?: string | null }).awb ?? (/^\d{8,15}$/.test(id) ? id : null);

    if (wantsRemittance) {
      const remitResult = await toolGetRemittanceStatus(id, brand);
      calls.push({ tool: "getRemittanceStatus", input: { query: id }, result: remitResult });
    }
    if (awb && (wantsLiveStatus || (!wantsRemittance && !wantsTimeline))) {
      const liveResult = await toolGetLiveShipmentStatus(awb, brand);
      calls.push({ tool: "getLiveShipmentStatus", input: { awb }, result: liveResult });
    }
    if (awb && wantsTimeline) {
      const timelineResult = await toolGetOrderTimeline(awb, brand);
      calls.push({ tool: "getOrderTimeline", input: { awb }, result: timelineResult });
    }
  }
  return calls;
}
