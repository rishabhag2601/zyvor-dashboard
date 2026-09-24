import { getDb } from "@/lib/db";
import { VOICE_AGENT_BRAND } from "./orders";
import { CALL_RESULT_ENDPOINTS } from "./callResultEndpoints";
import { cancelShipmentForBrand } from "@/app/api/shipmozo/shipment-cancel";

// Shared by both call-outcome (the old on_end push_call_outcome tool) and
// sarvam-webhook (Instant Outbound's result webhook) — same 5-value raw
// outcome model, same OrderCall/escalation rule, regardless of which Sarvam
// mechanism produced it. See docs/voice-agent-api.md for the full contract.
export const VALID_RAW_OUTCOMES = ["confirmed", "cancelled", "unclear", "wrong_person", "not_reachable"] as const;
export type RawOutcome = (typeof VALID_RAW_OUTCOMES)[number];

export const OUTCOME_FIELD_VALUE: Record<RawOutcome, string> = {
  confirmed: "ORDER_CONFIRMED",
  cancelled: "ORDER_CANCEL",
  unclear: "NOT_REACHABLE",
  wrong_person: "NOT_REACHABLE",
  not_reachable: "NOT_REACHABLE",
};

export interface ApplyCallOutcomeResult {
  slot: 1 | 2;
  fieldValue: string;
  autoCancelled: boolean;
  autoCancelError: string | null;
  needsManualReview: boolean;
}

type OrderLike = { name: string };
type ShipmentLike = { id: number; status: string } | null;

// Writes the 1st/2nd Call slot + runs the cancel-escalation rule (never a
// flat "cancelled = cancel"):
//   attempt 1, cancelled                                -> flag only, never auto-cancel.
//   attempt 2, cancelled, AND the 1st call's RAW outcome
//     (from EITHER call-outcome or sarvam-webhook) was
//     literally "not_reachable"                         -> auto-cancel for real.
//   anything else that's cancelled                      -> flag only.
// `source` is recorded on OrderCall.calledBy and in the staff-review comment
// — distinguishes which Sarvam mechanism (on_end tool vs Instant Outbound
// webhook) actually wrote the row, useful during the transition between them.
export async function applyCallOutcome(
  order: OrderLike,
  shipment: ShipmentLike,
  rawOutcome: RawOutcome,
  source: string
): Promise<ApplyCallOutcomeResult> {
  const db = getDb(VOICE_AGENT_BRAND);
  const fieldValue = OUTCOME_FIELD_VALUE[rawOutcome];

  // Which attempt is this? 1st Call unset -> attempt 1; 1st set + 2nd unset
  // -> attempt 2; both already set (shouldn't normally happen — the
  // dashboard only has 2 call slots) -> fall back to overwriting 2nd Call,
  // "latest call wins" same as the manual call-logging route, and never
  // auto-cancel from that fallback (safest default for an unmodeled case).
  const [call1, call2] = await Promise.all([
    db.orderCall.findUnique({
      where: { brand_orderName_callNumber: { brand: VOICE_AGENT_BRAND, orderName: order.name, callNumber: 1 } },
    }),
    db.orderCall.findUnique({
      where: { brand_orderName_callNumber: { brand: VOICE_AGENT_BRAND, orderName: order.name, callNumber: 2 } },
    }),
  ]);
  const attempt: 1 | 2 | 3 = !call1 ? 1 : !call2 ? 2 : 3;
  const slot: 1 | 2 = attempt === 1 ? 1 : 2;

  await db.orderCall.upsert({
    where: { brand_orderName_callNumber: { brand: VOICE_AGENT_BRAND, orderName: order.name, callNumber: slot } },
    create: { brand: VOICE_AGENT_BRAND, orderName: order.name, callNumber: slot, outcome: fieldValue, calledBy: source },
    update: { outcome: fieldValue, calledAt: new Date(), calledBy: source },
  });

  let autoCancelled = false;
  let autoCancelError: string | null = null;
  let needsManualReview = false;

  if (rawOutcome === "cancelled") {
    if (attempt === 2) {
      const call1Log = await db.voiceAgentLog.findFirst({
        where: {
          brand: VOICE_AGENT_BRAND,
          endpoint: { in: ["call-outcome", ...CALL_RESULT_ENDPOINTS] },
          orderId: order.name,
          callNumber: 1,
        },
        orderBy: { createdAt: "desc" },
      });
      if (call1Log?.outcome === "not_reachable") {
        if (shipment) {
          const cancelResult = await cancelShipmentForBrand(VOICE_AGENT_BRAND, shipment.id, true);
          autoCancelled = cancelResult.body.ok === true;
          if (!autoCancelled) {
            autoCancelError = cancelResult.body.error ?? "Cancel failed";
            needsManualReview = true;
          }
        } else {
          autoCancelError = "No shipment record found to cancel";
          needsManualReview = true;
        }
      } else {
        needsManualReview = true; // 2nd-call cancel, but 1st call wasn't not_reachable
      }
    } else {
      needsManualReview = true; // attempt 1 (or unmodeled attempt 3+) cancel — never auto
    }

    if (needsManualReview) {
      const existing = await db.orderComment.findUnique({ where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName: order.name } } });
      const flagLine = `🎙️ Cancel requested via ${source} (call ${slot}) — ${new Date().toISOString()}. Needs staff review/action.`;
      const newComment = existing?.comment ? `${flagLine}\n\n${existing.comment}` : flagLine;
      await db.orderComment.upsert({
        where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName: order.name } },
        create: { brand: VOICE_AGENT_BRAND, orderName: order.name, comment: newComment, updatedBy: source },
        update: { comment: newComment, updatedBy: source },
      });
    }
  }

  return { slot, fieldValue, autoCancelled, autoCancelError, needsManualReview };
}
