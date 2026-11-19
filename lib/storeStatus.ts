// Go-live guard. Nothing that contacts a store's customers or spends money
// (AI calls, WhatsApp, customer mail, social replies, courier booking,
// pickups, cancels, AI agents, automations) runs for a store that is not
// LIVE. Two layers:
//   1. middleware: LIVE_ONLY_API_RULES (lib/zyvorAccess.ts) answer
//      403 { code: "STORE_NOT_LIVE" } before the route runs;
//   2. assertStoreLive() inside the shared senders themselves, so crons,
//      webhooks and in-process runners are covered too.
// The three legacy stores are always LIVE (no DB read; see getStoreStatus).
// Unknown or unreadable status counts as not live: fail closed.
import { NextResponse } from "next/server";
import { getStoreStatus } from "./storeRegistry";
import { isLegacyStoreId } from "./stores";

export type LiveCapability =
  | "ai_call"
  | "whatsapp_send"
  | "customer_email"
  | "social_reply"
  | "courier_booking"
  | "pickup"
  | "order_cancel"
  | "ai_agent"
  | "automation"
  | "shopify_write";

export class StoreNotLiveError extends Error {
  readonly code = "STORE_NOT_LIVE";
  constructor(public store: string, public capability: LiveCapability, public storeStatus: string | null) {
    super(`Store "${store}" is ${storeStatus ?? "unknown"}: ${capability} is available after the store goes live`);
    this.name = "StoreNotLiveError";
  }
}

export async function isStoreLive(store: string): Promise<boolean> {
  if (isLegacyStoreId(store)) return true;
  try {
    return (await getStoreStatus(store)) === "LIVE";
  } catch (err) {
    console.error(`[storeStatus] status of ${store} unreadable, treating as not live: ${(err as Error).message}`);
    return false;
  }
}

export async function assertStoreLive(store: string, capability: LiveCapability): Promise<void> {
  if (isLegacyStoreId(store)) return;
  if (!(await isStoreLive(store))) {
    let status: string | null = null;
    try {
      status = await getStoreStatus(store);
    } catch {
      // already logged
    }
    throw new StoreNotLiveError(store, capability, status);
  }
}

export const STORE_NOT_LIVE_MESSAGE = "Available after your store goes live";

export function storeNotLiveResponse(store: string, capability: string, status: string | null): NextResponse {
  return NextResponse.json({ error: STORE_NOT_LIVE_MESSAGE, code: "STORE_NOT_LIVE", store, capability, status }, { status: 403 });
}

// For route handlers: turn a StoreNotLiveError from a sender into the 403.
export function notLiveOrThrow(err: unknown): NextResponse {
  if (err instanceof StoreNotLiveError) return storeNotLiveResponse(err.store, err.capability, err.storeStatus);
  throw err;
}
