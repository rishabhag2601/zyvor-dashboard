"use client";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useParams } from "next/navigation";
import { inr, toISTDate, todayIST, fmtDate } from "@/lib/format";
import DateRangePicker, { computeRange } from "@/app/components/DateRangePicker";
import { PhoneIcon, BotIcon, BoltIcon, NoteIcon } from "@/app/components/Icons";
import StatTile from "@/app/components/StatTile";
import AttemptsFilter, { matchesAttempts, type AttemptsChoice } from "@/app/components/AttemptsFilter";
import CountedMultiSelect from "@/app/components/MultiSelectFilter";
import { PieChart, Pie, Cell, Tooltip as RTooltip, Legend, ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, ComposedChart, Line } from "recharts";
import { isAiConfirmed, isAiCancelled, isAiPendingReview, formatAiCallLabel, AI_CONFIRMED_PARTIAL } from "@/lib/voiceAgent/aiCallingShared";
import { paymentTypeLabel } from "@/lib/paymentType";

/* ─────────────────────────── shared bits ─────────────────────────── */

interface Shipment {
  id: number;
  orderId: string | null;
  referenceId: string | null;
  shopifyOrderName: string | null;
  customerName: string | null;
  customerPhone: string | null;
  codStatus: "confirmed" | "cancelled" | null;
  orderCreatedAt: string | null;
  lineItems: { title: string; quantity: number; price: number | null }[] | null;
  call1: { outcome: string; calledAt: string } | null;
  call2: { outcome: string; calledAt: string } | null;
  comment: string | null;
  awbNumber: string | null;
  lrNumber: string | null;
  status: string;
  courier: string | null;
  paymentType: string | null;
  codAmount: number | null;
  shippingCost: number | null;
  pickupScheduled: boolean;
  lastSynced: string | null;
  expectedDelivery: string | null;
  orderDate: string | null;
  statusUpdatedAt: string | null;
  returnReasonId: number | null;
  customerRequest: string | null;
  reasonComment: string | null;
  rtoDelivered: boolean;
  trackingBroken: boolean;
  orderTags: string[];
  customerOrderCount: number | null;
  customerOrders: CustomerHistoryOrder[] | null;
  shimozoInternalId: number | null;
  consigneePinCode: string | null;
  place: string | null; // delivery district (Pincode table) or raw consignee city/state fallback, pre-joined server-side — see CustomerNameCell
  aiCall: { outcome: string | null; attempts: number; outcomeAttempt: number | null; lastCalledAt: string | null } | null; // AI Calling module (Zyvor-only) — see lib/voiceAgent/aiCallingShared.ts
}

// Only these statuses may be cancelled — a shipment already in transit,
// delivered, RTO, or already cancelled cannot be cancelled here.
const CANCELLABLE_SHIPMENT_STATUSES = new Set(["new_order", "pickup_scheduled"]);

interface Warehouse {
  id: number;
  shipmozoId: string;
  addressTitle: string;
  name: string | null;
  pincode: string;
  city: string | null;
  state: string | null;
  isDefault: boolean;
  status: string;
}

const C = {
  bg: "#ffffff", border: "#e6e9f1", ink: "#101a33", dim: "#4a5670",
  faint: "#8a94aa", field: "#f7f8fc", fieldBorder: "#d6dbe6", accent: "#4a54e1",
};

const STATUS_MAP: Record<string, { label: string; color: string; bg: string }> = {
  new_order:        { label: "New Order",        color: "#8a94aa", bg: "rgba(85,85,119,0.12)" },
  delivered:        { label: "Delivered",        color: "#0f9960", bg: "rgba(15, 153, 96,0.12)" },
  in_transit:       { label: "In Transit",        color: "#2563eb", bg: "rgba(59,130,246,0.12)" },
  out_for_delivery: { label: "Out for Delivery",  color: "#4a54e1", bg: "rgba(74, 84, 225,0.12)" },
  pickup_scheduled: { label: "Pickup Scheduled",  color: "#7c3aed", bg: "rgba(167,139,250,0.12)" },
  picked_up:        { label: "Picked Up",         color: "#b45309", bg: "rgba(245,158,11,0.12)" },
  return_initiated: { label: "Return Initiated",  color: "#b45309", bg: "rgba(245,158,11,0.12)" },
  rto:              { label: "RTO",               color: "#dc2f4a", bg: "rgba(220, 47, 74,0.12)" },
  cancelled:        { label: "Cancelled",         color: "#dc2f4a", bg: "rgba(220, 47, 74,0.12)" },
  pending:          { label: "Pending",           color: "#8a94aa", bg: "rgba(85,85,119,0.12)" },
};

function StatusBadge({ status }: { status: string }) {
  const s = STATUS_MAP[status] ?? { label: status, color: "#4a5670", bg: "rgba(136,136,170,0.12)" };
  return (
    <span style={{ background: s.bg, color: s.color, border: `1px solid ${s.color}33`, borderRadius: "20px", padding: "3px 10px", fontSize: "11px", fontWeight: 600, whiteSpace: "nowrap" }}>{s.label}</span>
  );
}

function CodBadge({ status, forceAutoConfirmed }: { status: "confirmed" | "cancelled" | null; forceAutoConfirmed?: boolean }) {
  // PREPAID orders, and orders tagged PPCOD (partial-payment COD — customer
  // already paid part of the order, no confirmation call needed), are
  // inherently confirmed. Render-time override only, same as COD_CANCELLED's
  // forceCancelled below — never written to DB, and wins over any actual
  // codStatus (a real call outcome, if one somehow exists on such an order,
  // is still visually superseded).
  if (forceAutoConfirmed) return <span style={{ fontSize: "10px", fontWeight: 600, padding: "2px 8px", borderRadius: "10px", background: "rgba(15, 153, 96,0.15)", color: "#0f9960" }}>Order Confirmed</span>;
  if (status === "confirmed") return <span style={{ fontSize: "10px", fontWeight: 600, padding: "2px 8px", borderRadius: "10px", background: "rgba(15, 153, 96,0.15)", color: "#0f9960" }}>Confirmed</span>;
  if (status === "cancelled") return <span style={{ fontSize: "10px", fontWeight: 600, padding: "2px 8px", borderRadius: "10px", background: "rgba(220, 47, 74,0.15)", color: "#dc2f4a" }}>Cancelled</span>;
  return <span style={{ fontSize: "10px", fontWeight: 600, padding: "2px 8px", borderRadius: "10px", background: "rgba(85,85,119,0.15)", color: C.faint }}>—</span>;
}

// Compact pill display of webparex order_tags (UNDELIVERED, fastrr, low,
// SR_STANDARD, rto_prediction_*, ...) — captured at bulk status-sync time,
// see /api/shipmozo/shipments/sync.
function StatusTagCell({ tags }: { tags: string[] }) {
  if (!tags || tags.length === 0) return <span style={{ fontSize: "11px", color: C.faint }}>—</span>;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "3px", maxWidth: "160px" }}>
      {tags.map((t) => (
        <span key={t} style={{ fontSize: "9px", fontWeight: 600, padding: "1px 6px", borderRadius: "8px", background: "rgba(136,136,170,0.15)", color: C.dim, whiteSpace: "nowrap" }}>{t}</span>
      ))}
    </div>
  );
}

// Set by sync-zyvor.mjs's track-order circuit breaker once an AWB has failed
// 10 consecutive polls — this order is no longer being polled at all, so it
// needs a human to look at the AWB directly rather than waiting on the cron.
function TrackingBrokenBadge({ broken }: { broken: boolean }) {
  if (!broken) return <span style={{ fontSize: "11px", color: C.faint }}>—</span>;
  return <span style={{ fontSize: "10px", fontWeight: 600, padding: "2px 8px", borderRadius: "10px", background: "rgba(220, 47, 74,0.15)", color: "#dc2f4a" }}>Tracking Broken</span>;
}

const CALL_OUTCOMES: { value: string; label: string; color: string }[] = [
  { value: "ORDER_CONFIRMED", label: "Order Confirmed", color: "#0f9960" },
  { value: "ORDER_CANCEL", label: "Order Cancel", color: "#dc2f4a" },
  { value: "NOT_REACHABLE", label: "Not Reachable", color: "#b45309" },
];

function CallButton({ orderId, callNumber, outcome, saving, forceCancelled, forceAutoConfirmed, forceReviewConfirmed, onSet }: {
  orderId: string; callNumber: 1 | 2; outcome: string | null; saving: boolean; forceCancelled?: boolean; forceAutoConfirmed?: boolean; forceReviewConfirmed?: boolean; onSet: (outcome: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const locked = forceCancelled || forceAutoConfirmed || forceReviewConfirmed;
  // Three render-time overrides, none written to DB — same pattern:
  // forceCancelled forces "Order Cancelled" — for a COD_CANCELLED tag, the
  // caller passes it for 1st Call ONLY (2nd Call stays actionable so the
  // user can manually trigger the real Shimozo+Shopify cancel from there);
  // for an AI Call cancel, the caller passes it for BOTH 1st and 2nd Call
  // (fixed 2026-09-16 — an AI cancel has already fired the real cancel by
  // the time this outcome exists, so 2nd Call has nothing left to stay
  // actionable for, and showing it un-cancelled was inconsistent/misleading).
  // PREPAID payment type OR the PPCOD tag (partial-payment COD — already
  // part-paid, no confirmation call needed) forces "Order Confirmed" and
  // wins over any real logged outcome. Auto-confirm checked first per the
  // explicit "wins regardless of manual call
  // outcomes" precedence rule.
  // forceReviewConfirmed (2026-09-16, RTO-risk confirmation) — an AI-Call
  // "confirmed" outcome from a risky customer (see lib/voiceAgent/aiCalling
  // .ts's assessCustomerRtoRisk) is written as AiCallOrder.outcome ===
  // "confirmed_partial", never a real OrderCall row. Caller passes this for
  // call1 ONLY, display-only "Order Confirmed" so it never bleeds into
  // "confirmed" being written to the real OrderCall table (which would wake
  // the Confirmed Shipment queue's own call1-based signal and ship a held
  // order) — call2 stays a normal actionable button so staff make the real
  // confirm-vs-cancel decision.
  const info = forceAutoConfirmed || forceReviewConfirmed
    ? { value: "ORDER_CONFIRMED", label: "Order Confirmed", color: "#0f9960" }
    : forceCancelled
    ? { value: "ORDER_CANCEL", label: "Order Cancelled", color: "#dc2f4a" }
    : CALL_OUTCOMES.find((o) => o.value === outcome);
  const color = info?.color ?? C.faint;
  const bg = info ? `${info.color}22` : "rgba(85,85,119,0.15)";
  return (
    <div style={{ position: "relative" }}>
      <button
        onClick={() => !locked && setOpen((v) => !v)}
        disabled={saving || locked}
        style={{ background: bg, color, border: `1px solid ${color}44`, borderRadius: "6px", padding: "4px 10px", fontSize: "11px", fontWeight: 600, cursor: locked ? "default" : saving ? "wait" : "pointer", whiteSpace: "nowrap", minWidth: "110px" }}
      >
        {saving ? "Saving…" : (info?.label ?? "Set outcome ▾")}
      </button>
      {open && !locked && (
        <div
          style={{ position: "absolute", left: 0, top: "100%", zIndex: 20, background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "8px", minWidth: "150px", boxShadow: "0 8px 24px rgba(16, 24, 40, 0.12)", overflow: "hidden" }}
          onMouseLeave={() => setOpen(false)}
        >
          {CALL_OUTCOMES.map((o) => (
            <button key={o.value} onClick={() => { setOpen(false); onSet(o.value); }} style={{ ...menuItem, color: o.color }}>
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Shipping's "AI Call" column — analytics surface for the AI Calling module
// (Zyvor-only, see lib/voiceAgent/aiCallingShared.ts). Read-only display; the
// AI Calling module's own detail drawer is where staff act on it.
function AiCallCell({ aiCall }: { aiCall: { outcome: string | null; attempts: number; outcomeAttempt: number | null } | null }) {
  const label = formatAiCallLabel(aiCall);
  if (!label) return <span style={{ fontSize: "11px", color: C.faint }}>—</span>;
  const color = aiCall?.outcome === "confirmed" ? "#0f9960" : isAiCancelled(aiCall?.outcome) ? "#dc2f4a" : isAiPendingReview(aiCall?.outcome) || aiCall?.outcome === "wrong_person" ? "#b45309" : C.dim;
  return <span style={{ fontSize: "10px", fontWeight: 600, padding: "2px 8px", borderRadius: "10px", background: `${color}22`, color, whiteSpace: "nowrap" }}>{label}</span>;
}

function CustomerNameCell({ name, orderCreatedAt, lineItems, place }: {
  name: string | null; orderCreatedAt: string | null; lineItems: { title: string; quantity: number; price?: number | null }[] | null; place?: string | null;
}) {
  const [hover, setHover] = useState(false);
  // Touch devices fire a synthetic mouseenter+click right after touchend, which
  // would otherwise immediately re-toggle (close) what the tap just opened —
  // React's onTouchStart is passive, so preventDefault() can't suppress that
  // sequence. Instead, remember the tap and have onClick ignore the ghost
  // click that follows it within the same interaction.
  const lastTouchRef = useRef(0);
  return (
    <div
      style={{ position: "relative", display: "inline-block" }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onTouchEnd={(e) => { e.stopPropagation(); lastTouchRef.current = Date.now(); setHover((h) => !h); }}
      onClick={(e) => {
        e.stopPropagation();
        if (Date.now() - lastTouchRef.current < 500) return;
        setHover((h) => !h);
      }}
    >
      <span style={{ cursor: orderCreatedAt || lineItems ? "help" : "default" }}>{name ?? "—"}</span>
      {hover && (
        <div style={{ position: "absolute", left: 0, top: "100%", marginTop: "4px", zIndex: 30, background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "8px", padding: "10px 12px", minWidth: "200px", maxWidth: "320px", boxShadow: "0 8px 24px rgba(16, 24, 40, 0.12)", pointerEvents: "none" }}>
          {!orderCreatedAt && !lineItems ? (
            <div style={{ fontSize: "11px", color: C.faint }}>Order details unavailable</div>
          ) : (
            <>
              {orderCreatedAt && <div style={{ fontSize: "11px", color: C.dim, fontWeight: 600, marginBottom: lineItems?.length || place ? "6px" : 0 }}>{fmtDate(orderCreatedAt, { day: "2-digit", month: "short", year: "numeric" })}</div>}
              {lineItems && lineItems.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                  {lineItems.map((li, i) => (
                    <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: "8px", fontSize: "11px", color: C.ink }}>
                      <span>{li.title} ×{li.quantity}</span>
                      <span style={{ color: C.dim, whiteSpace: "nowrap", flexShrink: 0 }}>
                        {li.price == null ? "price n/a" : li.quantity > 1 ? `${inr(li.price)} × ${li.quantity}` : inr(li.price)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {place && <div style={{ fontSize: "11px", color: C.faint, marginTop: lineItems?.length ? "4px" : 0 }}>📍 {place}</div>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function orderItemsLabel(items: { title: string; quantity: number }[] | null): string {
  if (!items || items.length === 0) return "—";
  return items.map((li) => `${li.title} ×${li.quantity}`).join(", ");
}

interface CustomerHistoryOrder {
  orderName: string;
  lineItems: { title: string; quantity: number }[] | null;
  orderDate: string | null;
  shipmentStatus: string | null;
  rtoDelivered: boolean;
  shopifyCancelled: boolean;
}

// Status for one row of the Mobile hover. Shipment status wins; an order with
// no Shipment row falls back to Shopify's own cancellation, else "No shipment".
function historyStatus(o: CustomerHistoryOrder): { label: string; color: string } {
  if (o.shipmentStatus === "rto") return { label: o.rtoDelivered ? "RTO Delivered" : "RTO", color: "#dc2f4a" };
  if (o.shipmentStatus === "undelivered") return { label: "NDR", color: "#b45309" };
  if (o.shipmentStatus) {
    const s = STATUS_MAP[o.shipmentStatus];
    return s ? { label: s.label, color: s.color } : { label: o.shipmentStatus, color: C.dim };
  }
  if (o.shopifyCancelled) return { label: "Cancelled", color: "#dc2f4a" };
  return { label: "No shipment", color: C.faint };
}

// Hover breakdown for the Mobile column's "N orders" count — same
// union-find cluster the count itself comes from (see /api/shipmozo/shipments),
// so no extra fetch on hover, just rendering data already in the row.
function CustomerOrderCountCell({ count, orders }: {
  count: number;
  orders: CustomerHistoryOrder[] | null;
}) {
  const [hover, setHover] = useState(false);
  const hasDetail = !!orders && orders.length > 0;
  return (
    <div style={{ position: "relative", display: "inline-block" }} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onClick={(e) => { e.stopPropagation(); setHover((h) => !h); }}>
      <span style={{ color: C.faint, fontSize: "10px", fontFamily: "inherit", cursor: hasDetail ? "help" : "default" }}>
        {count} order{count !== 1 ? "s" : ""}
      </span>
      {hover && hasDetail && (
        <div style={{ position: "absolute", left: 0, top: "100%", marginTop: "4px", zIndex: 30, background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "8px", padding: "8px", width: "390px", maxHeight: "220px", overflowY: "auto", boxShadow: "0 8px 24px rgba(16, 24, 40, 0.12)" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "10px", tableLayout: "fixed" }}>
            <colgroup><col style={{ width: "72px" }} /><col /><col style={{ width: "70px" }} /><col style={{ width: "84px" }} /></colgroup>
            <thead>
              <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                <th style={{ textAlign: "left", padding: "3px 4px", color: C.faint, fontWeight: 600 }}>Order</th>
                <th style={{ textAlign: "left", padding: "3px 4px", color: C.faint, fontWeight: 600 }}>Item</th>
                <th style={{ textAlign: "left", padding: "3px 4px", color: C.faint, fontWeight: 600 }}>Date</th>
                <th style={{ textAlign: "left", padding: "3px 4px", color: C.faint, fontWeight: 600 }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {orders!.map((o) => (
                <tr key={o.orderName} style={{ borderBottom: `1px solid ${C.border}` }}>
                  <td style={{ padding: "3px 4px", color: C.ink, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{o.orderName}</td>
                  <td style={{ padding: "3px 4px", color: C.dim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={orderItemsLabel(o.lineItems)}>
                    {orderItemsLabel(o.lineItems)}
                  </td>
                  <td style={{ padding: "3px 4px", color: C.dim, whiteSpace: "nowrap" }}>{o.orderDate ? fmtDate(o.orderDate, { day: "2-digit", month: "short", year: "numeric" }) : "—"}</td>
                  {(() => { const st = historyStatus(o); return (
                    <td style={{ padding: "3px 4px", color: st.color, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={st.label}>{st.label}</td>
                  ); })()}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function truncateComment(text: string, max = 15): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

// Matches ONLY the AI Calling module's customer-cancellation flag line
// (lib/voiceAgent/aiCalling.ts's applyAiCallOutcome, cancelled branch) — the
// "🤖 AI Call:" prefix is unique to that one module (confirmed via a
// repo-wide grep); the cancellation and "customer confirmed" flag lines are
// matched (wrong_person isn't — no transcript popup asked for it). The
// captured timestamp is the exact
// new Date().toISOString() written by the same request that created the
// matching VoiceAgentLog row, used server-side (comment-call-detail/route.ts)
// to disambiguate if more than one call log matches the same order+call#.
// Extended 2026-09-24 to AI-confirmed calls too ("customer confirmed", written
// by applyAiCallOutcome on every confirm, and on risky partial confirms) so
// staff can read a confirmed call's transcript the same way.
const AI_CALL_NOTE_RE = /^🤖 AI Call: customer (requested cancellation|confirmed) \(call (\d+)\) — (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\./;

interface AiCallRef { callNumber: number; timestamp: string; kind: "cancelled" | "confirmed" }

// A comment is one or more flag lines prepended over time, separated by a
// blank line (see aiCalling.ts's flagOrderComment) — each block is checked
// independently so an older cancellation flag buried under newer notes is
// still clickable, not just the most recent one.
function parseCommentBlocks(comment: string): { text: string; call: AiCallRef | null }[] {
  return comment.split("\n\n").map((block) => {
    const m = block.match(AI_CALL_NOTE_RE);
    return { text: block, call: m ? { kind: m[1] === "confirmed" ? "confirmed" : "cancelled", callNumber: Number(m[2]), timestamp: m[3] } : null };
  });
}

const AI_NOTE_COLOR = { cancelled: "#dc2f4a", confirmed: "#0f9960" } as const;

function CommentCell({ comment, orderId, saving, onSave }: { comment: string | null; orderId: string | null; saving: boolean; onSave: (text: string) => void }) {
  const [hover, setHover] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(comment ?? "");
  const [modalRef, setModalRef] = useState<AiCallRef | null>(null);

  const blocks = comment ? parseCommentBlocks(comment) : [];
  const primaryCall = blocks.find((b) => b.call)?.call ?? null;
  const callColor = primaryCall ? AI_NOTE_COLOR[primaryCall.kind] : null;

  const openEditor = () => { setDraft(comment ?? ""); setEditing(true); setHover(false); };
  const save = () => {
    setEditing(false);
    if (draft.trim() !== (comment ?? "")) onSave(draft);
  };

  return (
    <div style={{ position: "relative", minWidth: "90px" }} onMouseEnter={() => !editing && setHover(true)} onMouseLeave={() => setHover(false)}>
      <div style={{ display: "flex", alignItems: "center", gap: "3px" }}>
        <button
          onClick={() => (primaryCall ? setModalRef(primaryCall) : openEditor())}
          title={primaryCall ? `View the AI ${primaryCall.kind === "confirmed" ? "confirmation" : "cancellation"} call — transcript` : undefined}
          style={{
            background: callColor ? `${callColor}1a` : comment ? "rgba(74, 84, 225,0.12)" : "transparent",
            border: `1px solid ${callColor ? `${callColor}44` : comment ? "#4f46e533" : C.border}`,
            borderRadius: "6px", padding: "4px 8px", fontSize: "11px", cursor: "pointer",
            color: callColor ?? (comment ? "#4a54e1" : C.faint), maxWidth: "110px", textAlign: "left",
            whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
          }}
        >
          {saving ? "Saving…" : comment ? <>{primaryCall ? <BotIcon size={12} /> : <NoteIcon size={12} />}{truncateComment(comment)}</> : "+ add note"}
        </button>
        {primaryCall && (
          <button onClick={openEditor} title="Edit note" style={{ background: "none", border: "none", cursor: "pointer", color: C.faint, fontSize: "11px", padding: "2px" }}>
            ✎
          </button>
        )}
      </div>

      {hover && !editing && (
        <div style={{ position: "absolute", left: 0, top: "100%", marginTop: "4px", zIndex: 30, background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "8px", padding: "10px 12px", minWidth: "180px", maxWidth: "260px", boxShadow: "0 8px 24px rgba(16, 24, 40, 0.12)" }}>
          {blocks.length === 0 ? (
            <div style={{ fontSize: "11px", color: C.faint }}>No comment yet.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              {blocks.map((b, i) => b.call ? (
                <div
                  key={i}
                  onClick={() => setModalRef(b.call)}
                  style={{ fontSize: "11px", color: AI_NOTE_COLOR[b.call.kind], whiteSpace: "pre-wrap", wordBreak: "break-word", cursor: "pointer", textDecoration: "underline", textDecorationStyle: "dotted" }}
                >
                  <BotIcon size={11} />{b.text.replace(/^🤖\s*/, "")}
                </div>
              ) : (
                <div key={i} style={{ fontSize: "11px", color: C.ink, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{b.text}</div>
              ))}
            </div>
          )}
        </div>
      )}

      {editing && (
        <div
          style={{ position: "absolute", left: 0, top: "100%", marginTop: "4px", zIndex: 31, background: "#ffffff", border: `1px solid ${C.accent}`, borderRadius: "8px", padding: "8px", minWidth: "220px", boxShadow: "0 8px 24px rgba(16, 24, 40, 0.12)" }}
          onClick={(e) => e.stopPropagation()}
        >
          <textarea
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); save(); } if (e.key === "Escape") setEditing(false); }}
            rows={3}
            placeholder="Call notes…"
            style={{ width: "100%", background: C.field, border: `1px solid ${C.fieldBorder}`, borderRadius: "6px", padding: "6px 8px", color: C.ink, fontSize: "12px", outline: "none", resize: "vertical", fontFamily: "inherit" }}
          />
          <div style={{ fontSize: "10px", color: C.faint, marginTop: "4px" }}>Enter to save, Esc to cancel</div>
        </div>
      )}

      {modalRef && orderId && (
        <AiCallNoteModal orderId={orderId} callRef={modalRef} onClose={() => setModalRef(null)} />
      )}
    </div>
  );
}

interface CancellationCallDetail {
  ok: boolean;
  transcript: string | null;
  summary: string | null;
  interactionId: string | null;
  audioUrl: string | null;
  audioError: string | null;
  error?: string;
}

// Popup for an AI-cancellation comment click — full transcript (always
// available, we already log it) plus a recording player when Sarvam's
// Analytics API has an audio_url for this interaction_id (not always — see
// lib/voiceAgent/recording.ts's own comment on why the webhook's own
// recording_url field can't be used instead).
function AiCallNoteModal({ orderId, callRef, onClose }: { orderId: string; callRef: AiCallRef; onClose: () => void }) {
  const { callNumber, timestamp, kind } = callRef;
  const [data, setData] = useState<CancellationCallDetail | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    const p = new URLSearchParams({ orderId, callNumber: String(callNumber), timestamp, outcome: kind });
    fetch(`/api/shipmozo/comment-call-detail?${p.toString()}`)
      .then((r) => r.json())
      .then((d) => setData(d))
      .catch(() => setData({ ok: false, transcript: null, summary: null, interactionId: null, audioUrl: null, audioError: null, error: "Request failed" }))
      .finally(() => setLoading(false));
  }, [orderId, callNumber, timestamp, kind]);

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.45)", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center" }} onClick={onClose}>
      <div
        style={{ width: "min(560px, 92vw)", maxHeight: "80vh", overflowY: "auto", background: "#fff", borderRadius: "12px", boxShadow: "0 16px 48px rgba(16,24,40,0.25)", padding: "20px" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
          <div>
            <h2 style={{ fontSize: "15px", fontWeight: 700, color: C.ink, margin: 0 }}><BotIcon size={15} />AI {kind === "confirmed" ? "Confirmation" : "Cancellation"} Call</h2>
            <div style={{ fontSize: "11px", color: C.faint, marginTop: "2px" }}>{orderId} · call {callNumber}</div>
          </div>
          <button onClick={onClose} style={{ border: "none", background: "none", fontSize: "18px", color: C.faint, cursor: "pointer" }}>×</button>
        </div>

        {loading ? (
          <div style={{ padding: "24px", textAlign: "center", color: C.faint, fontSize: "12px" }}>Loading…</div>
        ) : !data?.ok ? (
          <div style={{ padding: "12px", fontSize: "12px", color: "#dc2f4a" }}>{data?.error ?? "Could not load this call."}</div>
        ) : (
          <>
            {data.summary && (
              <div style={{ fontSize: "12px", color: C.ink, background: C.field, borderRadius: "8px", padding: "8px 10px", marginBottom: "12px" }}>
                <strong>Summary:</strong> {data.summary}
              </div>
            )}

            <div style={{ marginBottom: "14px" }}>
              <div style={{ fontSize: "11px", fontWeight: 700, color: C.dim, textTransform: "uppercase", letterSpacing: "0.03em", marginBottom: "6px" }}>Recording</div>
              {data.audioUrl ? (
                <>
                  <audio controls src={data.audioUrl} style={{ width: "100%" }} />
                  <div style={{ fontSize: "10px", color: C.faint, marginTop: "4px" }}>
                    Doesn&apos;t play? <a href={data.audioUrl} target="_blank" rel="noreferrer" style={{ color: C.accent }}>Open the recording directly ↗</a> — Sarvam's audio URL is Cloudflare-protected and may only load if this browser is also logged into Sarvam's own console (confirmed: our server can't fetch it at all, even with our API key — a Sarvam platform limitation, not fixable from this app).
                  </div>
                </>
              ) : (
                <div style={{ fontSize: "11px", color: C.faint, background: C.field, borderRadius: "8px", padding: "8px 10px" }}>
                  {data.audioError ?? "No recording available for this call."}
                </div>
              )}
            </div>

            <div>
              <div style={{ fontSize: "11px", fontWeight: 700, color: C.dim, textTransform: "uppercase", letterSpacing: "0.03em", marginBottom: "6px" }}>Transcript</div>
              {data.transcript ? (
                <pre style={{ fontSize: "11px", color: C.ink, whiteSpace: "pre-wrap", wordBreak: "break-word", background: C.field, borderRadius: "8px", padding: "10px", margin: 0, fontFamily: "inherit" }}>
                  {data.transcript}
                </pre>
              ) : (
                <div style={{ fontSize: "11px", color: C.faint }}>No transcript logged for this call.</div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const NONE_VALUE = "__NONE__"; // sentinel for "column is empty/null" as a selectable filter option

function filterDisplayLabel(v: string): string {
  return v === NONE_VALUE ? "Not set" : v === PARTIAL_PAID ? "Partial Paid" : v;
}

// Type filter value for COD + PPCOD tag (shown as "Partial Paid", see
// lib/paymentType.ts). Must match app/api/shipmozo/shipments/route.ts.
const PARTIAL_PAID = "PARTIAL_PAID";

// Auto-confirm triggers: PREPAID payment, the Shopify tag PPCOD
// (partial-payment COD — customer already part-paid, no confirmation call
// needed), or an AI Call confirmed outcome (see lib/voiceAgent/aiCallingShared.ts
// — the "any signal confirms -> all confirmation indicators show confirmed"
// rule from the AI Calling module). Single source of truth for both the
// badge/button render-time overrides below AND the effective* filter
// helpers, so they can never drift apart the way codStatus/call1/call2 vs
// their display already once did.
// Towish (2026-09-25): every order is prepaid or partly paid, so every
// Towish order counts as confirmed — no confirmation calls for that brand.
// Mirrored in IS_AUTO_CONFIRMED_SQL (shipments route) and confirmed-shipments.
function isAutoConfirmed(s: { brand?: string; paymentType: string | null; orderTags: string[]; aiCall?: { outcome: string | null } | null }): boolean {
  return s.brand === "towish" || s.paymentType === "PREPAID" || s.orderTags.includes("PPCOD") || isAiConfirmed(s.aiCall?.outcome);
}

// Effective (displayed) value for the COD Confirmed / 1st Call / 2nd Call
// columns — must mirror CodBadge's and CallButton's own override precedence
// exactly, so filtering (esp. "Not Set") matches what the cell actually
// shows. Filtering on the raw codStatus/call1/call2 DB fields instead of
// these would wrongly bucket auto-confirmed and COD_CANCELLED-forced orders
// under "Not Set", since those overrides are render-time only and never
// written to call1/call2.
function effectiveCodStatus(s: { codStatus: "confirmed" | "cancelled" | null; paymentType: string | null; orderTags: string[]; aiCall?: { outcome: string | null } | null }): string {
  if (isAutoConfirmed(s)) return "confirmed"; // forceAutoConfirmed wins unconditionally, same as CodBadge
  return s.codStatus ?? NONE_VALUE;
}
// applyCancelOverride: false for 2nd Call — a COD_CANCELLED TAG (GoKwik)
// shows 1st Call auto-cancelled but leaves 2nd Call actionable ("Set
// outcome") so the user can manually trigger the real Shimozo+Shopify
// cancel from there instead of nothing being left to click. An AI-Call
// cancel is different and applies to BOTH calls unconditionally — by the
// time that outcome exists, the real cancel has ALREADY fired (see
// lib/voiceAgent/aiCalling.ts's applyAiCallOutcome), so there's nothing
// left for 2nd Call to stay actionable for; leaving it showing "Set
// outcome" would be actively misleading (fixed 2026-09-16, was previously
// call1-only, same gap this comment now documents on purpose).
function effectiveCallOutcome(outcome: string | null, s: { codStatus: "confirmed" | "cancelled" | null; paymentType: string | null; orderTags: string[]; aiCall?: { outcome: string | null } | null }, applyCancelOverride = true): string {
  if (isAutoConfirmed(s)) return "ORDER_CONFIRMED"; // forceAutoConfirmed, checked first, same as CallButton
  if (isAiCancelled(s.aiCall?.outcome)) return "ORDER_CANCEL"; // unconditional — applies to call1 AND call2
  if (applyCancelOverride && isAiPendingReview(s.aiCall?.outcome)) return "ORDER_CONFIRMED"; // forceReviewConfirmed, call1 only — same param call1-only callers already pass for the COD_CANCELLED case
  if (applyCancelOverride && s.codStatus === "cancelled") return "ORDER_CANCEL"; // forceCancelled, call1 only
  return outcome ?? NONE_VALUE;
}

// Multi-select dropdown filter — used for Status, Type, Status_tag, Courier,
// COD Confirmed, 1st/2nd Call. Options are the DISTINCT values actually
// present in the loaded data (computed by the caller), not a static list.
function MultiSelectFilter({ options, selected, onChange, labelFor }: {
  options: string[]; selected: Set<string>; onChange: (next: Set<string>) => void; labelFor?: (v: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const toLabel = labelFor ?? filterDisplayLabel;
  const toggle = (v: string) => {
    const next = new Set(selected);
    if (next.has(v)) next.delete(v); else next.add(v);
    onChange(next);
  };
  const summary = selected.size === 0 ? "All" : selected.size === 1 ? toLabel([...selected][0]) : `${selected.size} selected`;
  const active = selected.size > 0;
  return (
    <div style={{ position: "relative" }}>
      <button
        onClick={() => setOpen((v) => !v)}
        style={{
          background: active ? "rgba(74, 84, 225,0.15)" : C.field, border: `1px solid ${active ? C.accent : C.fieldBorder}`,
          borderRadius: "5px", padding: "4px 6px", fontSize: "10px", color: active ? "#4a54e1" : C.faint,
          cursor: "pointer", width: "100%", textAlign: "left", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "4px",
          overflow: "hidden",
        }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{summary}</span>
        <span style={{ fontSize: "8px", flexShrink: 0 }}>▾</span>
      </button>
      {open && (
        <div
          style={{ position: "absolute", left: 0, top: "100%", marginTop: "2px", zIndex: 25, background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "8px", minWidth: "170px", maxHeight: "230px", overflowY: "auto", boxShadow: "0 8px 24px rgba(16, 24, 40, 0.12)" }}
          onMouseLeave={() => setOpen(false)}
        >
          {selected.size > 0 && (
            <button onClick={() => onChange(new Set())} style={{ ...menuItem, color: "#dc2f4a", borderBottom: `1px solid ${C.border}`, fontWeight: 600 }}>
              Clear
            </button>
          )}
          {options.length === 0 && <div style={{ padding: "8px 10px", fontSize: "11px", color: C.faint }}>No values</div>}
          {options.map((o) => (
            <label key={o} style={{ display: "flex", alignItems: "center", gap: "6px", padding: "6px 10px", fontSize: "11px", color: C.ink, cursor: "pointer" }}>
              <input type="checkbox" checked={selected.has(o)} onChange={() => toggle(o)} />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{toLabel(o)}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

// Searchable single-select combobox — click to see the full option list,
// type to narrow it. Used for the Shipments tab's Items filter (server-side,
// one `item` param) where the option list (distinct product titles) can get long.
function ItemSearchFilter({ options, value, onChange }: { options: string[]; value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  const searchLower = search.trim().toLowerCase();
  const filteredOptions = searchLower ? options.filter((o) => o.toLowerCase().includes(searchLower)) : options;
  const active = !!value;

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        onClick={() => { setOpen((v) => !v); setSearch(""); }}
        style={{
          background: active ? "rgba(74, 84, 225,0.15)" : C.field, border: `1px solid ${active ? C.accent : C.fieldBorder}`,
          borderRadius: "5px", padding: "4px 6px", fontSize: "10px", color: active ? "#4a54e1" : C.faint,
          cursor: "pointer", width: "100%", textAlign: "left", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "4px",
          overflow: "hidden",
        }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{value || "All items"}</span>
        <span style={{ fontSize: "8px", flexShrink: 0 }}>▾</span>
      </button>
      {open && (
        <div style={{ position: "absolute", left: 0, top: "100%", marginTop: "2px", zIndex: 25, background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "8px", width: "240px", maxHeight: "280px", display: "flex", flexDirection: "column", boxShadow: "0 8px 24px rgba(16, 24, 40, 0.12)" }}>
          <input
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search items…"
            style={{ margin: "6px", padding: "5px 8px", fontSize: "11px", border: `1px solid ${C.fieldBorder}`, borderRadius: "5px", outline: "none" }}
          />
          <div style={{ overflowY: "auto" }}>
            <button onClick={() => { onChange(""); setOpen(false); }} style={{ ...menuItem, color: value ? "#dc2f4a" : C.ink, fontWeight: 600, borderBottom: `1px solid ${C.border}` }}>
              All items
            </button>
            {filteredOptions.length === 0 && <div style={{ padding: "8px 10px", fontSize: "11px", color: C.faint }}>No matches</div>}
            {filteredOptions.map((o) => (
              <button
                key={o}
                onClick={() => { onChange(o); setOpen(false); }}
                style={{ ...menuItem, color: value === o ? "#4a54e1" : C.ink, fontWeight: value === o ? 600 : 400, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
              >
                {o}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// Searchable multi-select combobox — same look as ItemSearchFilter, but
// with checkboxes so several products can be picked at once. Used for the
// Confirmed Shipment queue's Items filter, so staff can select every order
// for a set of products and assign a courier in one go.
function ItemMultiSearchFilter({ options, selected, onChange }: { options: string[]; selected: Set<string>; onChange: (next: Set<string>) => void }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  const searchLower = search.trim().toLowerCase();
  const filteredOptions = searchLower ? options.filter((o) => o.toLowerCase().includes(searchLower)) : options;
  const active = selected.size > 0;
  const summary = selected.size === 0 ? "All items" : selected.size === 1 ? [...selected][0] : `${selected.size} items`;
  const toggle = (v: string) => {
    const next = new Set(selected);
    if (next.has(v)) next.delete(v); else next.add(v);
    onChange(next);
  };
  // Adds every option the search currently shows (keeps earlier picks).
  const selectShown = () => onChange(new Set([...selected, ...filteredOptions]));

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        onClick={() => { setOpen((v) => !v); setSearch(""); }}
        title={active ? [...selected].join("\n") : undefined}
        style={{
          background: active ? "rgba(74, 84, 225,0.15)" : C.field, border: `1px solid ${active ? C.accent : C.fieldBorder}`,
          borderRadius: "5px", padding: "4px 6px", fontSize: "10px", color: active ? "#4a54e1" : C.faint,
          cursor: "pointer", width: "100%", textAlign: "left", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "4px",
          overflow: "hidden",
        }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{summary}</span>
        <span style={{ fontSize: "8px", flexShrink: 0 }}>▾</span>
      </button>
      {open && (
        <div style={{ position: "absolute", left: 0, top: "100%", marginTop: "2px", zIndex: 25, background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "8px", width: "260px", maxHeight: "320px", display: "flex", flexDirection: "column", boxShadow: "0 8px 24px rgba(16, 24, 40, 0.12)" }}>
          <input
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search items…"
            style={{ margin: "6px", padding: "5px 8px", fontSize: "11px", border: `1px solid ${C.fieldBorder}`, borderRadius: "5px", outline: "none" }}
          />
          <div style={{ display: "flex", borderBottom: `1px solid ${C.border}` }}>
            <button onClick={selectShown} disabled={filteredOptions.length === 0} style={{ ...menuItem, color: "#4a54e1", fontWeight: 600 }}>
              {searchLower ? "Select shown" : "Select all"}
            </button>
            <button onClick={() => onChange(new Set())} disabled={!active} style={{ ...menuItem, color: active ? "#dc2f4a" : C.faint, fontWeight: 600, textAlign: "right" }}>
              Clear{active ? ` (${selected.size})` : ""}
            </button>
          </div>
          <div style={{ overflowY: "auto" }}>
            {filteredOptions.length === 0 && <div style={{ padding: "8px 10px", fontSize: "11px", color: C.faint }}>No matches</div>}
            {filteredOptions.map((o) => (
              <label key={o} title={o} style={{ display: "flex", alignItems: "center", gap: "6px", padding: "6px 10px", fontSize: "11px", color: C.ink, cursor: "pointer" }}>
                <input type="checkbox" checked={selected.has(o)} onChange={() => toggle(o)} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: selected.has(o) ? 600 : 400 }}>{o}</span>
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// Free-text contains-filter — used for Order, Customer, Mobile, Shipmozo ID, AWB.
function TextColumnFilter({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      style={{ background: C.field, border: `1px solid ${value ? C.accent : C.fieldBorder}`, borderRadius: "5px", padding: "4px 6px", fontSize: "10px", color: C.ink, outline: "none", width: "100%" }}
    />
  );
}

function StatCard({ label, value, color, sub }: { label: string; value: string | number; color: string; sub?: string }) {
  return <StatTile label={label} value={value} accent={color} sub={sub} />;
}

const inputStyle: React.CSSProperties = {
  background: C.field, border: `1px solid ${C.fieldBorder}`, borderRadius: "6px",
  padding: "7px 10px", color: C.ink, fontSize: "13px", outline: "none", width: "100%",
};
const btn = (enabled = true): React.CSSProperties => ({
  padding: "7px 18px", borderRadius: "6px", border: "none",
  background: enabled ? C.accent : "#d6dbe6", color: enabled ? "#ffffff" : C.faint,
  fontSize: "13px", fontWeight: 600, cursor: enabled ? "pointer" : "not-allowed", whiteSpace: "nowrap",
});

function Card({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", padding: "18px", marginBottom: "18px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
        <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>{title}</div>
        {right}
      </div>
      {children}
    </div>
  );
}

function Field({ label, ...props }: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label style={{ display: "block" }}>
      <span style={{ fontSize: "11px", color: C.faint, fontWeight: 600, display: "block", marginBottom: "4px" }}>{label}</span>
      <input {...props} style={inputStyle} />
    </label>
  );
}

function Note({ kind, children }: { kind: "ok" | "err" | "warn"; children: React.ReactNode }) {
  const map = { ok: ["#0f9960", "rgba(15, 153, 96,0.15)"], err: ["#dc2f4a", "rgba(220, 47, 74,0.15)"], warn: ["#b45309", "rgba(245,158,11,0.15)"] };
  const [color, bg] = map[kind];
  return (
    <div style={{ fontSize: "12px", fontWeight: 600, padding: "8px 12px", borderRadius: "7px", background: bg, color, border: `1px solid ${color}44`, marginTop: "10px" }}>{children}</div>
  );
}

const TABS = ["Shipments", "Confirmed Shipment", "Create Order", "Rate & Serviceability", "Warehouses", "RTO", "COD Remittance", "NDR", "Print Labels", "Report", "Out For Delivery", "Product_Quantity"] as const;
type Tab = (typeof TABS)[number];

// Tabs whose data is date-ranged against the webparex panel (or, for COD
// Remittance, filtered client-side against the shared range — see
// CodRemittanceTab; or, for RTO, against the local wallet passbook — see
// RTOTab / /api/shipmozo/rto/list) and so consume the module-level
// date-range picker below. Shipments also consumes it, but differently —
// filtered by Order.createdAt (order-placed date) rather than any
// status/event date, and OFF by default (opt-in checkbox) rather than
// always-applied, since this tab's whole point is finding any order
// regardless of when it moved — see ShipmentsTab's orderDateFilterOn.
// Confirmed Shipment has no date concept at all (queue of currently-pending
// orders, not a historical list), same for Create Order, Rate &
// Serviceability, Warehouses — Report already has its OWN independent
// DateRangePicker (a real user-facing control, not a hardcoded default) and
// is deliberately left alone so switching the module range doesn't yank a
// range out from under a report someone's mid-review on.
const DATE_RANGE_TABS = new Set<Tab>(["NDR", "Out For Delivery", "Print Labels", "COD Remittance", "RTO", "Shipments"]);

/* ─────────────────────────── main page ─────────────────────────── */

export default function ShippingPage() {
  const [tab, setTab] = useState<Tab>("Shipments");
  const [configured, setConfigured] = useState<boolean | null>(null);
  // Shared across NDR / Out For Delivery / Print Labels / COD Remittance —
  // set once here, switching tabs keeps it, changing it re-fetches whichever
  // tab is active (each tab's own load effect depends on these props).
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  useEffect(() => {
    fetch("/api/status").then((r) => r.json()).then((d) => setConfigured(!!d.shipmozo)).catch(() => setConfigured(false));
  }, []);

  return (
    <div style={{ padding: "24px 28px", maxWidth: "1200px", margin: "0 auto" }}>
      <div style={{ marginBottom: "18px" }}>
        <h1 style={{ fontSize: "24px", fontWeight: 800, color: C.ink, margin: 0 }}>Shipping</h1>
        <p style={{ fontSize: "13px", color: C.faint, marginTop: "4px" }}>Shipmozo — orders, couriers, tracking, warehouses &amp; returns</p>
      </div>

      {configured === false && (
        <Note kind="warn">Shipmozo not configured — add your public &amp; private keys in Settings. You can still view existing shipments below.</Note>
      )}

      {/* Module-level date range — shared by NDR / Out For Delivery / Print
          Labels / COD Remittance (see DATE_RANGE_TABS above). */}
      <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "10px", padding: "10px 14px", marginTop: "14px", display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
        <span style={{ fontSize: "11px", fontWeight: 600, color: C.faint, whiteSpace: "nowrap" }}>Date range</span>
        <DateRangePicker defaultPreset="30d" onChange={(s, e) => { setDateFrom(s); setDateTo(e); }} />
        <span style={{ fontSize: "11px", color: C.faint, marginLeft: "auto", whiteSpace: "nowrap" }}>
          {dateFrom && dateTo ? `${dateFrom} → ${dateTo}` : ""}
          {dateFrom && !DATE_RANGE_TABS.has(tab) ? " · not used by this tab" : ""}
        </span>
      </div>

      {/* Tabs */}
      {/* Tab bar (redesign 2026-09-25): text tabs on one hairline, the active
          tab underlined in the accent. */}
      <div style={{ display: "flex", gap: "2px", marginTop: "16px", marginBottom: "20px", flexWrap: "wrap", borderBottom: `1px solid ${C.border}` }}>
        {TABS.map((t) => (
          <button key={t} onClick={() => setTab(t)} style={{
            padding: "10px 14px", border: "none", borderBottom: `2px solid ${tab === t ? C.accent : "transparent"}`,
            marginBottom: "-1px", background: "transparent", color: tab === t ? C.ink : C.dim,
            fontSize: "13px", fontWeight: tab === t ? 700 : 500, cursor: "pointer", borderRadius: "8px 8px 0 0",
          }}>{t.replace(/_/g, " ")}</button>
        ))}
      </div>

      {tab === "Shipments" && <ShipmentsTab dateFrom={dateFrom} dateTo={dateTo} />}
      {tab === "Confirmed Shipment" && <ConfirmedShipmentTab />}
      {tab === "Create Order" && <CreateOrderTab />}
      {tab === "Rate & Serviceability" && <RateTab />}
      {tab === "Warehouses" && <WarehousesTab />}
      {tab === "RTO" && <RTOTab dateFrom={dateFrom} dateTo={dateTo} />}
      {tab === "COD Remittance" && <CodRemittanceTab dateFrom={dateFrom} dateTo={dateTo} />}
      {tab === "NDR" && <NdrTab dateFrom={dateFrom} dateTo={dateTo} />}
      {tab === "Print Labels" && <PrintLabelsTab dateFrom={dateFrom} dateTo={dateTo} />}
      {tab === "Report" && <ReportTab />}
      {tab === "Out For Delivery" && <OutForDeliveryTab dateFrom={dateFrom} dateTo={dateTo} />}
      {tab === "Product_Quantity" && <ProductQuantityTab />}
    </div>
  );
}

/* ─────────────────────────── Shipments ─────────────────────────── */

// Fixed enums for the Shipments tab's filter dropdowns — these are stable
// business vocabularies (webparex/Shopify's own tag values), not derived
// from loaded data, so they don't need a facets query. Only courier and
// orderTags are genuinely data-driven (free text) — see the facets fetch
// below.
const PAYMENT_TYPE_OPTIONS = ["COD", PARTIAL_PAID, "PREPAID", NONE_VALUE];
const COD_STATUS_OPTIONS = ["confirmed", "cancelled", NONE_VALUE];
const CALL_OPTIONS = [...CALL_OUTCOMES.map((o) => o.value), NONE_VALUE];
const STATUS_OPTIONS = Object.keys(STATUS_MAP);
const TRACKING_BROKEN_OPTIONS = ["yes", "no"];
// AI Call column outcome filter (added 2026-09-22) — every state
// formatAiCallLabel (lib/voiceAgent/aiCallingShared.ts) can render, as its
// own raw category rather than the fully-formatted "(call N)" string:
// "not_reachable" is a pseudo-value this filter/the server SQL derive (a row
// exists, still in-progress, at least one attempt so far — displays as "Not
// reached (N)"); "exhausted" is historical-only (no longer produced, see
// CLAUDE.md's 2026-09-22 cap-removal entry) but real old rows still carry
// it; NONE_VALUE is "no AiCallOrder row at all" (column shows "—").
const AI_CALL_OUTCOME_OPTIONS = ["confirmed", AI_CONFIRMED_PARTIAL, "cancelled", "not_reachable", "wrong_person", "exhausted", NONE_VALUE];
function aiCallOutcomeLabel(v: string): string {
  if (v === NONE_VALUE) return "Not set (—)";
  if (v === "confirmed") return "Confirmed";
  if (v === AI_CONFIRMED_PARTIAL) return "Confirmed — review";
  if (v === "cancelled") return "Cancelled";
  if (v === "not_reachable") return "Not reachable";
  if (v === "wrong_person") return "Wrong person";
  if (v === "exhausted") return "Cancelled (attempts exhausted, historical)";
  return v;
}

function ShipmentsTab({ dateFrom, dateTo }: { dateFrom: string; dateTo: string }) {
  const [rows, setRows] = useState<Shipment[]>([]);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [stats, setStats] = useState({ total: 0, delivered: 0, inTransit: 0, rto: 0, totalShippingCost: 0 });
  const [courierOptions, setCourierOptions] = useState<string[]>([]);
  const [orderTagOptions, setOrderTagOptions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncingShopify, setSyncingShopify] = useState(false);
  const [syncingNew, setSyncingNew] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err" | "warn"; text: string } | null>(null);
  const [openMenu, setOpenMenu] = useState<number | null>(null);
  const [linkRow, setLinkRow] = useState<{ id: number; name: string } | null>(null);
  const [linkId, setLinkId] = useState("");
  const [callSaving, setCallSaving] = useState<string | null>(null); // `${shipmentId}:${callNumber}`
  const [commentSaving, setCommentSaving] = useState<number | null>(null); // shipmentId
  const [cancellingId, setCancellingId] = useState<number | null>(null); // shipmentId — disables the Cancel Order button while the real Shimozo call is in flight

  // ── Search + per-column filters — now drive the server query (debounced
  // fetch below) instead of a client-side useMemo. Multi-select filters use
  // empty Set = "no restriction"; a value must be in the set to match once
  // active.
  const [globalSearch, setGlobalSearch] = useState("");
  const [fStatus, setFStatus] = useState<Set<string>>(new Set());
  const [fPaymentType, setFPaymentType] = useState<Set<string>>(new Set());
  const [fOrderTags, setFOrderTags] = useState<Set<string>>(new Set());
  const [fCourier, setFCourier] = useState<Set<string>>(new Set());
  const [fCodStatus, setFCodStatus] = useState<Set<string>>(new Set());
  const [fCall1, setFCall1] = useState<Set<string>>(new Set());
  const [fCall2, setFCall2] = useState<Set<string>>(new Set());
  const [fTrackingBroken, setFTrackingBroken] = useState<Set<string>>(new Set());
  const [fOrderCount, setFOrderCount] = useState<Set<string>>(new Set()); // Mobile column's "N orders" count filter
  const [fAiCall, setFAiCall] = useState<Set<string>>(new Set()); // AI Call column's outcome filter
  const [fOrderText, setFOrderText] = useState("");
  const [fCustomerText, setFCustomerText] = useState("");
  const [fMobileText, setFMobileText] = useState("");
  const [fShipmozoIdText, setFShipmozoIdText] = useState("");
  const [fAwbText, setFAwbText] = useState("");
  const [fItem, setFItem] = useState("");
  const [itemOptions, setItemOptions] = useState<string[]>([]);
  const [orderCountOptions, setOrderCountOptions] = useState<string[]>([]); // distinct order-counts present, derived server-side

  // Optional order-date filter — OFF by default (shows all ~1089 orders,
  // current behavior unchanged) even though the shared Shipping-level range
  // always has SOME concrete value (defaults to "Last 30D" the moment the
  // module mounts). Shipments deliberately does NOT auto-apply that shared
  // value like NDR/OFD/etc do — it's opt-in here, filtering by
  // Order.createdAt (a fixed property of the order), not by any status/event
  // date, since this is the "search any order regardless of when it moved"
  // tab. Toggle on to apply the CURRENT shared range; toggle off (or use the
  // shared picker's own All-time preset) to go back to showing everything.
  const [orderDateFilterOn, setOrderDateFilterOn] = useState(false);

  const clearAllFilters = () => {
    setGlobalSearch("");
    setFStatus(new Set()); setFPaymentType(new Set()); setFOrderTags(new Set()); setFCourier(new Set());
    setFCodStatus(new Set()); setFCall1(new Set()); setFCall2(new Set()); setFTrackingBroken(new Set());
    setFOrderCount(new Set()); setFAiCall(new Set());
    setFOrderText(""); setFCustomerText(""); setFMobileText(""); setFShipmozoIdText(""); setFAwbText(""); setFItem("");
    setOrderDateFilterOn(false);
  };
  const anyFilterActive = Boolean(
    globalSearch || fStatus.size || fPaymentType.size || fOrderTags.size || fCourier.size || fCodStatus.size || fCall1.size || fCall2.size || fTrackingBroken.size
    || fOrderCount.size || fAiCall.size
    || fOrderText || fCustomerText || fMobileText || fShipmozoIdText || fAwbText || fItem || orderDateFilterOn
  );

  // Derived (not a separate boolean state) so the button's highlighted state
  // can never desync from reality — if the user manually reopens the Status/
  // COD Confirmed/1st/2nd Call dropdowns and changes any one of them while
  // this is "on", it correctly un-highlights instead of lying about what's
  // actually applied.
  const newOrdersFilterActive =
    fStatus.size === 1 && fStatus.has("new_order")
    && fCodStatus.size === 1 && fCodStatus.has(NONE_VALUE)
    && fCall1.size === 1 && fCall1.has(NONE_VALUE)
    && fCall2.size === 1 && fCall2.has(NONE_VALUE);
  const toggleNewOrdersFilter = () => {
    if (newOrdersFilterActive) {
      setFStatus(new Set()); setFCodStatus(new Set()); setFCall1(new Set()); setFCall2(new Set());
    } else {
      setFStatus(new Set(["new_order"])); setFCodStatus(new Set([NONE_VALUE])); setFCall1(new Set([NONE_VALUE])); setFCall2(new Set([NONE_VALUE]));
    }
  };

  const statusLabel = (v: string) => (v === NONE_VALUE ? "Not set" : STATUS_MAP[v]?.label ?? v);
  const codStatusLabel = (v: string) => (v === NONE_VALUE ? "Not set" : v === "confirmed" ? "Confirmed" : v === "cancelled" ? "Cancelled" : v);
  const callOutcomeLabel = (v: string) => (v === NONE_VALUE ? "Not set" : CALL_OUTCOMES.find((o) => o.value === v)?.label ?? v);

  // Data-driven dropdown options (courier/orderTags are free text) — fetched
  // once and cached server-side for 2 min; independent of pagination/filters.
  useEffect(() => {
    fetch("/api/shipmozo/shipments/facets").then((r) => r.json()).then((d) => {
      setCourierOptions(d.courier ?? []);
      setOrderTagOptions(d.orderTags ?? []);
      setItemOptions(d.items ?? []);
      setOrderCountOptions((d.orderCounts ?? []).map((n: number) => String(n)));
    }).catch(() => {});
  }, []);

  const loadStats = useCallback(async () => {
    const r = await fetch("/api/shipmozo/shipments/stats");
    const d = await r.json();
    setStats({ total: d.total ?? 0, delivered: d.delivered ?? 0, inTransit: d.inTransit ?? 0, rto: d.rto ?? 0, totalShippingCost: d.totalShippingCost ?? 0 });
  }, []);
  useEffect(() => { loadStats(); }, [loadStats]);

  // "New Orders" queue size — status=new_order AND COD Confirmed/1st Call/2nd
  // Call all blank (untouched). Reuses the main list endpoint's own
  // server-side filtering (full-dataset count via `total`, not the loaded
  // page) with the EXACT same NONE_VALUE sentinel + status="new_order" the
  // filter button itself applies below, so this count can never drift from
  // what clicking the button actually shows. Independent of the currently
  // active UI filters — refreshed at every point that can move an order in
  // or out of this set (sync, call outcome saved, cancel, schedule, link).
  const [newOrdersCount, setNewOrdersCount] = useState(0);
  const loadNewOrdersCount = useCallback(async () => {
    const p = new URLSearchParams({ status: "new_order", codStatus: NONE_VALUE, call1: NONE_VALUE, call2: NONE_VALUE, limit: "1" });
    const r = await fetch(`/api/shipmozo/shipments?${p.toString()}`);
    const d = await r.json();
    setNewOrdersCount(d.total ?? 0);
  }, []);
  useEffect(() => { loadNewOrdersCount(); }, [loadNewOrdersCount]);

  const buildQuery = useCallback(() => {
    const p = new URLSearchParams();
    p.set("page", String(page));
    p.set("limit", String(pageSize));
    if (globalSearch.trim()) p.set("search", globalSearch.trim());
    if (fOrderText) p.set("orderText", fOrderText);
    if (fCustomerText) p.set("customerText", fCustomerText);
    if (fMobileText) p.set("mobileText", fMobileText);
    if (fShipmozoIdText) p.set("shipmozoIdText", fShipmozoIdText);
    if (fAwbText) p.set("awbText", fAwbText);
    if (fItem) p.set("item", fItem);
    if (fStatus.size) p.set("status", [...fStatus].join(","));
    if (fPaymentType.size) p.set("paymentType", [...fPaymentType].join(","));
    if (fOrderTags.size) p.set("orderTags", [...fOrderTags].join(","));
    if (fCourier.size) p.set("courier", [...fCourier].join(","));
    if (fCodStatus.size) p.set("codStatus", [...fCodStatus].join(","));
    if (fCall1.size) p.set("call1", [...fCall1].join(","));
    if (fCall2.size) p.set("call2", [...fCall2].join(","));
    if (fTrackingBroken.size) p.set("trackingBroken", [...fTrackingBroken].join(","));
    if (fOrderCount.size) p.set("orderCount", [...fOrderCount].join(","));
    if (fAiCall.size) p.set("aiCall", [...fAiCall].join(","));
    if (orderDateFilterOn && dateFrom && dateTo) {
      p.set("orderDateFilterOn", "1");
      p.set("dateFrom", dateFrom);
      p.set("dateTo", dateTo);
    }
    return p.toString();
  }, [page, pageSize, globalSearch, fOrderText, fCustomerText, fMobileText, fShipmozoIdText, fAwbText, fItem, fStatus, fPaymentType, fOrderTags, fCourier, fCodStatus, fCall1, fCall2, fTrackingBroken, fOrderCount, fAiCall, orderDateFilterOn, dateFrom, dateTo]);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await fetch(`/api/shipmozo/shipments?${buildQuery()}`);
    const d = await r.json();
    setRows(d.rows ?? []);
    setTotal(d.total ?? 0);
    setPages(d.pages ?? 1);
    setLoading(false);
  }, [buildQuery]);

  // Any filter change jumps back to page 1 — a stale page number from a
  // narrower/wider result set would otherwise show an empty or wrong page.
  const filtersSignatureFirstRun = useRef(true);
  useEffect(() => {
    if (filtersSignatureFirstRun.current) { filtersSignatureFirstRun.current = false; return; }
    setPage(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [globalSearch, fOrderText, fCustomerText, fMobileText, fShipmozoIdText, fAwbText, fItem, fStatus, fPaymentType, fOrderTags, fCourier, fCodStatus, fCall1, fCall2, fTrackingBroken, fOrderCount, fAiCall, orderDateFilterOn, dateFrom, dateTo, pageSize]);

  // Debounced server fetch — fires 300ms after the last change to any filter
  // or page/pageSize, so fast typing in a text filter doesn't fire a request
  // per keystroke.
  useEffect(() => {
    const t = setTimeout(() => { load(); }, 300);
    return () => clearTimeout(t);
  }, [load]);

  // Triggers Shimozo's own channel-sync (pulls new Shopify orders INTO
  // Shimozo) — automates the manual panel step. Distinct from "Sync Shimozo"
  // below, which pulls status FROM Shimozo into this dashboard.
  const syncShopify = async () => {
    setSyncingShopify(true); setMsg(null);
    const r = await fetch("/api/shipmozo/shipments/sync-shopify", { method: "POST" });
    const d = await r.json();
    if (d.error === "not_configured") setMsg({ kind: "warn", text: d.message ?? "Webparex token not configured — set WEBPAREX_TOKEN" });
    else if (d.error) setMsg({ kind: "err", text: d.message ?? d.error });
    else setMsg({ kind: "ok", text: d.count != null ? `Shopify orders synced to Shimozo (${d.count})` : (d.message ?? "Shopify orders synced to Shimozo") });
    setSyncingShopify(false);
  };

  // On-demand version of scripts/sync-zyvor.mjs's Stage 3 (importNewShipments)
  // — that stage only otherwise runs on the 5-min cron, so an order that's
  // already placed + synced to Shimozo could sit invisible in this tab for
  // up to ~5 minutes. Two steps, chained, so one click gives a fully usable
  // row instead of a blank shell: (1) /import-new creates a local Shipment
  // row for any order that doesn't have one at all yet (v1 API, candidate-
  // guess lookup — often can't resolve a BRAND-NEW order Shimozo hasn't
  // finished ingesting, same limitation the cron itself has); (2) the
  // existing /sync route (webparex panel, ref_order_id-matched) enriches
  // that row's orderId/status/AWB/etc — proven live 2026-09-16 that this
  // step alone can fully enrich a shell row the cron already created but
  // left blank, since it matches by Shopify order name even when the local
  // orderId is still null. Running both covers "row doesn't exist yet" AND
  // "row exists but is blank" in one click. Distinct from "Sync Shopify"
  // (pushes NEW Shopify orders into Shimozo itself, doesn't touch our DB).
  const fetchNewOrders = async () => {
    setSyncingNew(true); setMsg(null);
    const r1 = await fetch("/api/shipmozo/shipments/import-new", { method: "POST" });
    const d1 = await r1.json();
    if (d1.error === "not_configured") {
      setMsg({ kind: "warn", text: d1.message ?? "Shipmozo v1 API key not configured" });
      setSyncingNew(false);
      return;
    }
    if (d1.error) {
      setMsg({ kind: "err", text: d1.message ?? d1.error });
      setSyncingNew(false);
      return;
    }
    const r2 = await fetch("/api/shipmozo/shipments/sync", { method: "POST" });
    const d2 = await r2.json();
    if (d2.error) {
      setMsg({ kind: "warn", text: `Fetched ${d1.imported} new order${d1.imported === 1 ? "" : "s"}, but the enrichment pass failed: ${d2.message ?? d2.error}` });
    } else {
      setMsg({ kind: "ok", text: `Fetched ${d1.imported} new order${d1.imported === 1 ? "" : "s"}, enriched ${d2.synced} — ${((d1.elapsedMs + d2.elapsedMs) / 1000).toFixed(1)}s` });
    }
    await Promise.all([load(), loadStats(), loadNewOrdersCount()]);
    setSyncingNew(false);
  };

  const syncAll = async () => {
    setSyncing(true); setMsg(null);
    const r = await fetch("/api/shipmozo/shipments/sync", { method: "POST" });
    const d = await r.json();
    if (d.error === "not_configured") setMsg({ kind: "warn", text: d.message ?? "Webparex token not configured — set WEBPAREX_TOKEN" });
    else if (d.error) setMsg({ kind: "err", text: d.message ?? d.error });
    else {
      const secs = (d.elapsedMs / 1000).toFixed(1);
      setMsg({ kind: "ok", text: `Synced ${d.synced}, skipped ${d.skippedTerminal} (delivered/cancelled), ${d.notFound} not in Shipmozo yet${d.failed ? `, ${d.failed} failed` : ""} — ${d.apiCalls} calls, ${secs}s` });
      await Promise.all([load(), loadStats(), loadNewOrdersCount()]);
    }
    setSyncing(false);
  };

  const linkOrderId = async () => {
    if (!linkRow || !linkId.trim()) return;
    const r = await fetch("/api/shipmozo/shipments", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: linkRow.id, orderId: linkId.trim() }) });
    const d = await r.json();
    if (d.error) setMsg({ kind: "err", text: d.error });
    else { setMsg({ kind: "ok", text: `Linked ${linkRow.name} to Shipmozo ID ${linkId.trim()}` }); setLinkRow(null); setLinkId(""); await load(); void loadNewOrdersCount(); }
  };

  const del = async (id: number) => {
    await fetch(`/api/shipmozo/shipments?id=${id}`, { method: "DELETE" });
    await Promise.all([load(), loadStats(), loadNewOrdersCount()]);
  };

  // Real, irreversible Shimozo shipment cancel. cancelChannelOrder controls
  // whether the linked Shopify order is cancelled too (Shimozo's own
  // channel-connected cancel, same call): false = shipment only (Actions-menu
  // "Cancel Order" — GoKwik handles Shopify-side separately for
  // customer-initiated cancels); true = shipment + Shopify (2nd Call → Order
  // Cancel below — covers non-responders GoKwik never touches). Core POST +
  // local status update only — callers own their own confirmation dialog and
  // in-flight disable state. `cancellingId` is shared across both entry
  // points so either one in-flight also disables the other for the same row.
  const performShimozoCancel = async (s: Shipment, cancelChannelOrder = false): Promise<{ ok: boolean; error?: string; message?: string }> => {
    setCancellingId(s.id);
    try {
      const r = await fetch("/api/shipmozo/shipments/cancel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ shipmentId: s.id, cancelChannelOrder }) });
      const d = await r.json();
      if (!d.ok) return { ok: false, error: d.error ?? "Cancel failed" };
      setRows((prev) => prev.map((row) => (row.id === s.id ? { ...row, status: "cancelled" } : row)));
      void loadStats();
      void loadNewOrdersCount();
      return { ok: true, message: d.message };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "Cancel failed" };
    } finally {
      setCancellingId(null);
    }
  };

  const cancel = async (s: Shipment) => {
    if (cancellingId) return; // guard against double-fire
    if (!window.confirm(`Cancel order ${s.shopifyOrderName ?? s.id} in Shimozo? This cancels the courier shipment and can't be undone. (The Shopify order itself isn't touched — GoKwik handles that separately.)`)) return;
    setMsg(null);
    const result = await performShimozoCancel(s);
    if (!result.ok) setMsg({ kind: "err", text: result.error ?? "Cancel failed" });
    else setMsg({ kind: "ok", text: `Cancelled ${s.shopifyOrderName ?? s.id} in Shimozo` });
  };

  const schedule = async (s: Shipment) => {
    if (!s.orderId) return;
    const r = await fetch("/api/shipmozo/schedule-pickup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order_id: s.orderId }) });
    const d = await r.json();
    if (d.error) setMsg({ kind: "err", text: d.error }); else { setMsg({ kind: "ok", text: `Pickup scheduled — AWB ${d.data?.awb_number ?? "?"}` }); await Promise.all([load(), loadStats(), loadNewOrdersCount()]); }
  };

  // 1st Call's outcomes (including its OWN "Order Cancel" option) are always
  // local notes only — no Shimozo action, per explicit scope. ONLY 2nd Call
  // → Order Cancel triggers the real, irreversible Shimozo cancel; on
  // success it falls through to also save the local outcome note. On
  // failure/decline, the local outcome is deliberately NOT saved — never
  // show "Order Cancel" locally unless Shimozo actually confirmed.
  const setCallOutcome = async (s: Shipment, callNumber: 1 | 2, outcome: string) => {
    if (!s.shopifyOrderName) { setMsg({ kind: "err", text: "No order name to log call against" }); return; }
    const key = `${s.id}:${callNumber}`;

    if (callNumber === 2 && outcome === "ORDER_CANCEL") {
      if (callSaving === key || cancellingId) return; // guard against double-fire
      if (!window.confirm(`Cancel order ${s.shopifyOrderName} — this cancels the shipment AND the Shopify order. Can't be undone.`)) return;
      setMsg(null);
      setCallSaving(key);
      const result = await performShimozoCancel(s, true); // cancel_channel_order:true — non-responders GoKwik never cancels on the Shopify side
      if (!result.ok) {
        setCallSaving(null);
        setMsg({ kind: "err", text: result.error ?? "Cancel failed" });
        return;
      }
      setMsg({ kind: "ok", text: `Cancelled ${s.shopifyOrderName} — shipment + Shopify order${result.message ? ` (${result.message})` : ""}` });
      // fall through — also save the local "Order Cancel" note below
    } else {
      setCallSaving(key);
    }

    const r = await fetch("/api/shipmozo/shipments/call", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderId: s.shopifyOrderName, callNumber, outcome }),
    });
    const d = await r.json();
    setCallSaving(null);
    if (d.error) { setMsg({ kind: "err", text: d.error }); return; }
    setRows((prev) => prev.map((row) => row.id === s.id
      ? { ...row, [callNumber === 1 ? "call1" : "call2"]: { outcome: d.call.outcome, calledAt: d.call.calledAt } }
      : row));
    void loadNewOrdersCount(); // this call's outcome may just have moved the order out of the New Orders queue
  };

  const setComment = async (s: Shipment, text: string) => {
    if (!s.shopifyOrderName) { setMsg({ kind: "err", text: "No order name to save comment against" }); return; }
    setCommentSaving(s.id);
    const r = await fetch("/api/shipmozo/shipments/comment", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderId: s.shopifyOrderName, comment: text }),
    });
    const d = await r.json();
    setCommentSaving(null);
    if (d.error) { setMsg({ kind: "err", text: d.error }); return; }
    setRows((prev) => prev.map((row) => row.id === s.id ? { ...row, comment: d.comment?.comment ?? null } : row));
  };

  const showLabel = async (s: Shipment) => {
    setMsg(null);
    const r = await fetch("/api/shipmozo/order-management/label-invoice", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shipmentId: s.id }),
    });
    const d = await r.json();
    if (!d.ok || !d.pdfBase64) { setMsg({ kind: "err", text: d.error ?? "Label generation failed" }); return; }
    const blob = base64ToBlob(d.pdfBase64, "application/pdf");
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `label-${(s.shopifyOrderName ?? s.orderId ?? String(s.id)).replace("#", "")}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const { total: statsTotal, delivered, inTransit, rto, totalShippingCost: totalCost } = stats;

  return (
    <>
      <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr) auto", gap: "10px", marginBottom: "18px", alignItems: "stretch" }}>
        <StatCard label="Total" value={statsTotal} color="#4a54e1" />
        <StatCard label="Delivered" value={delivered} color="#0f9960" sub={statsTotal ? `${Math.round(delivered / statsTotal * 100)}%` : undefined} />
        <StatCard label="In Transit" value={inTransit} color="#2563eb" />
        <StatCard label="RTO" value={rto} color="#dc2f4a" sub={statsTotal ? `${Math.round(rto / statsTotal * 100)}%` : undefined} />
        <StatCard label="Shipping Cost" value={inr(totalCost)} color="#b45309" />
        <div style={{ display: "flex", flexDirection: "column", gap: "8px", justifyContent: "center" }}>
          <button onClick={syncShopify} disabled={syncingShopify} style={btn(!syncingShopify)}>{syncingShopify ? "Syncing…" : "Sync Shopify"}</button>
          <button onClick={fetchNewOrders} disabled={syncingNew} style={btn(!syncingNew)} title="Pull orders already synced to Shimozo into this tab immediately, instead of waiting for the 5-min cron">{syncingNew ? "Fetching…" : "Fetch New Orders"}</button>
          <button onClick={syncAll} disabled={syncing} style={btn(!syncing)}>{syncing ? "Syncing…" : "Sync Shimozo"}</button>
          <button
            onClick={toggleNewOrdersFilter}
            style={{
              padding: "7px 18px", borderRadius: "6px", fontSize: "13px", fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap",
              border: `1px solid ${newOrdersFilterActive ? "#b45309" : C.fieldBorder}`,
              background: newOrdersFilterActive ? "#b45309" : C.field,
              color: newOrdersFilterActive ? "#ffffff" : C.ink,
            }}
            title="New, untouched orders — status New Order, with COD Confirmed / 1st Call / 2nd Call all blank"
          >
            {newOrdersFilterActive ? `✓ New Orders (${newOrdersCount})` : `New Orders (${newOrdersCount})`}
          </button>
        </div>
      </div>

      {msg && <Note kind={msg.kind}>{msg.text}</Note>}

      {linkRow && (
        <div onClick={() => { setLinkRow(null); setLinkId(""); }} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, padding: "20px" }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "12px", padding: "20px 24px", width: "360px", maxWidth: "95vw" }}>
            <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink, marginBottom: "6px" }}>Link Shipmozo Order ID</div>
            <div style={{ fontSize: "12px", color: C.dim, marginBottom: "14px" }}>Order: <strong style={{ color: C.ink }}>{linkRow.name}</strong></div>
            <div style={{ fontSize: "11px", color: C.faint, marginBottom: "4px", fontWeight: 600 }}>SHIPMOZO ORDER ID</div>
            <input
              autoFocus
              value={linkId}
              onChange={(e) => setLinkId(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && linkOrderId()}
              placeholder="e.g. 1464 or TOW-1464"
              style={{ ...inputStyle, marginBottom: "14px" }}
            />
            <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
              <button onClick={() => { setLinkRow(null); setLinkId(""); }} style={btn(false)}>Cancel</button>
              <button onClick={linkOrderId} disabled={!linkId.trim()} style={btn(!!linkId.trim())}>Save & Sync</button>
            </div>
          </div>
        </div>
      )}


      <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", overflow: "hidden", marginTop: "14px" }}>
        <div style={{ padding: "14px 18px", borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
          <span style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>All Shipments</span>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <span style={{ fontSize: "12px", color: C.faint, whiteSpace: "nowrap" }}>
              {anyFilterActive ? `${total} matching (of ${statsTotal})` : `${total} total`}
            </span>
            {anyFilterActive && (
              <button onClick={clearAllFilters} style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: "6px", padding: "5px 10px", color: "#dc2f4a", fontSize: "11px", fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" }}>
                Clear all filters
              </button>
            )}
            <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "11px", color: orderDateFilterOn ? C.ink : C.faint, fontWeight: orderDateFilterOn ? 600 : 400, cursor: "pointer", whiteSpace: "nowrap" }}>
              <input type="checkbox" checked={orderDateFilterOn} onChange={(e) => setOrderDateFilterOn(e.target.checked)} disabled={!dateFrom || !dateTo} />
              {orderDateFilterOn && dateFrom && dateTo
                ? `Filtered by order date: ${dateFrom} → ${dateTo}`
                : "Filter by order date"}
            </label>
            <div style={{ position: "relative" }}>
              <input
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                placeholder="Search name, mobile, AWB, order, courier…"
                style={{ ...inputStyle, width: "260px", padding: "7px 26px 7px 10px" }}
              />
              {globalSearch && (
                <button
                  onClick={() => setGlobalSearch("")}
                  title="Clear search"
                  style={{ position: "absolute", right: "6px", top: "50%", transform: "translateY(-50%)", background: "none", border: "none", color: C.faint, cursor: "pointer", fontSize: "13px", lineHeight: 1, padding: "2px" }}
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        </div>
        {loading && rows.length === 0 ? (
          <div style={{ padding: "32px", textAlign: "center", color: C.faint }}>Loading…</div>
        ) : statsTotal === 0 ? (
          <div style={{ padding: "32px", textAlign: "center", color: C.faint }}>No shipments yet. Create one in the Create Order tab.</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                  {["Order", "Customer", "Mobile", "Status_tag", "COD Confirmed", "1st Call", "2nd Call", "AI Call", "Comments", "Type", "Status", "ITEMS", "Shipmozo ID", "AWB", "Courier", "Tracking", "Cost", "Est. Delivery", "Synced", "Actions"].map((h) => (
                    <th key={h} style={{ padding: "10px 12px", textAlign: "left", color: C.faint, fontWeight: 600, whiteSpace: "nowrap" }}>{h}</th>
                  ))}
                </tr>
                <tr style={{ borderBottom: `1px solid ${C.border}`, background: "rgba(74, 84, 225,0.04)" }}>
                  <td style={{ padding: "6px 12px" }}><TextColumnFilter value={fOrderText} onChange={setFOrderText} placeholder="Filter…" /></td>
                  <td style={{ padding: "6px 12px" }}><TextColumnFilter value={fCustomerText} onChange={setFCustomerText} placeholder="Filter…" /></td>
                  <td style={{ padding: "6px 12px", minWidth: "110px" }}>
                    <TextColumnFilter value={fMobileText} onChange={setFMobileText} placeholder="Filter…" />
                    <div style={{ marginTop: "4px" }}>
                      <MultiSelectFilter options={orderCountOptions} selected={fOrderCount} onChange={setFOrderCount} labelFor={(v) => `${v} order${v === "1" ? "" : "s"}`} />
                    </div>
                  </td>
                  <td style={{ padding: "6px 12px", minWidth: "120px" }}><MultiSelectFilter options={orderTagOptions} selected={fOrderTags} onChange={setFOrderTags} /></td>
                  <td style={{ padding: "6px 12px", minWidth: "110px" }}><MultiSelectFilter options={COD_STATUS_OPTIONS} selected={fCodStatus} onChange={setFCodStatus} labelFor={codStatusLabel} /></td>
                  <td style={{ padding: "6px 12px", minWidth: "110px" }}><MultiSelectFilter options={CALL_OPTIONS} selected={fCall1} onChange={setFCall1} labelFor={callOutcomeLabel} /></td>
                  <td style={{ padding: "6px 12px", minWidth: "110px" }}><MultiSelectFilter options={CALL_OPTIONS} selected={fCall2} onChange={setFCall2} labelFor={callOutcomeLabel} /></td>
                  <td style={{ padding: "6px 12px", minWidth: "120px" }}><MultiSelectFilter options={AI_CALL_OUTCOME_OPTIONS} selected={fAiCall} onChange={setFAiCall} labelFor={aiCallOutcomeLabel} /></td>
                  <td style={{ padding: "6px 12px" }} />
                  <td style={{ padding: "6px 12px", minWidth: "100px" }}><MultiSelectFilter options={PAYMENT_TYPE_OPTIONS} selected={fPaymentType} onChange={setFPaymentType} /></td>
                  <td style={{ padding: "6px 12px", minWidth: "110px" }}><MultiSelectFilter options={STATUS_OPTIONS} selected={fStatus} onChange={setFStatus} labelFor={statusLabel} /></td>
                  <td style={{ padding: "6px 12px", minWidth: "150px" }}><ItemSearchFilter options={itemOptions} value={fItem} onChange={setFItem} /></td>
                  <td style={{ padding: "6px 12px" }}><TextColumnFilter value={fShipmozoIdText} onChange={setFShipmozoIdText} placeholder="Filter…" /></td>
                  <td style={{ padding: "6px 12px" }}><TextColumnFilter value={fAwbText} onChange={setFAwbText} placeholder="Filter…" /></td>
                  <td style={{ padding: "6px 12px", minWidth: "120px" }}><MultiSelectFilter options={[...courierOptions, NONE_VALUE]} selected={fCourier} onChange={setFCourier} /></td>
                  <td style={{ padding: "6px 12px", minWidth: "100px" }}><MultiSelectFilter options={TRACKING_BROKEN_OPTIONS} selected={fTrackingBroken} onChange={setFTrackingBroken} labelFor={(v) => (v === "yes" ? "Tracking Broken" : "OK")} /></td>
                  <td style={{ padding: "6px 12px" }} />
                  <td style={{ padding: "6px 12px" }} />
                  <td style={{ padding: "6px 12px" }} />
                  <td style={{ padding: "6px 12px" }} />
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr><td colSpan={20} style={{ padding: "28px", textAlign: "center", color: C.faint }}>No shipments match the current filters.</td></tr>
                ) : rows.map((s) => (
                  <tr key={s.id} style={{ borderBottom: `1px solid ${C.border}` }}>
                    <td style={{ padding: "11px 12px", color: C.ink, fontWeight: 600 }}>{s.shopifyOrderName ?? "—"}</td>
                    <td style={{ padding: "11px 12px", color: C.dim }}>
                      <CustomerNameCell name={s.customerName} orderCreatedAt={s.orderCreatedAt} lineItems={s.lineItems} place={s.place} />
                    </td>
                    <td style={{ padding: "11px 12px", color: C.dim, fontFamily: "monospace", fontSize: "11px" }}>
                      {s.customerPhone ?? "Missing"}
                      {s.customerOrderCount != null && (
                        <div style={{ marginTop: "2px" }}>
                          <CustomerOrderCountCell count={s.customerOrderCount} orders={s.customerOrders} />
                        </div>
                      )}
                    </td>
                    <td style={{ padding: "11px 12px" }}><StatusTagCell tags={s.orderTags} /></td>
                    <td style={{ padding: "11px 12px" }}><CodBadge status={s.codStatus} forceAutoConfirmed={isAutoConfirmed(s)} /></td>
                    <td style={{ padding: "11px 12px" }}>
                      <CallButton orderId={s.shopifyOrderName ?? ""} callNumber={1} outcome={s.call1?.outcome ?? null} saving={callSaving === `${s.id}:1`} forceCancelled={s.codStatus === "cancelled" || isAiCancelled(s.aiCall?.outcome)} forceAutoConfirmed={isAutoConfirmed(s)} forceReviewConfirmed={isAiPendingReview(s.aiCall?.outcome)} onSet={(o) => setCallOutcome(s, 1, o)} />
                    </td>
                    <td style={{ padding: "11px 12px" }}>
                      <CallButton orderId={s.shopifyOrderName ?? ""} callNumber={2} outcome={s.call2?.outcome ?? null} saving={callSaving === `${s.id}:2`} forceCancelled={isAiCancelled(s.aiCall?.outcome)} forceAutoConfirmed={isAutoConfirmed(s)} onSet={(o) => setCallOutcome(s, 2, o)} />
                    </td>
                    <td style={{ padding: "11px 12px" }}><AiCallCell aiCall={s.aiCall} /></td>
                    <td style={{ padding: "11px 12px" }}>
                      <CommentCell comment={s.comment} orderId={s.shopifyOrderName} saving={commentSaving === s.id} onSave={(text) => setComment(s, text)} />
                    </td>
                    <td style={{ padding: "11px 12px" }}>
                      {s.paymentType && (
                        <span style={{ fontSize: "10px", fontWeight: 600, padding: "2px 7px", borderRadius: "10px",
                          background: s.paymentType === "COD" ? "rgba(245,158,11,0.15)" : "rgba(74, 84, 225,0.15)",
                          color: s.paymentType === "COD" ? "#b45309" : "#6366f1" }}>
                          {paymentTypeLabel(s.paymentType, s.orderTags)}{s.paymentType === "COD" && s.codAmount ? ` ₹${s.codAmount}` : ""}
                        </span>
                      )}
                    </td>
                    <td style={{ padding: "11px 12px" }}><StatusBadge status={s.status} /></td>
                    <td style={{ padding: "11px 12px" }}><ItemsCell items={s.lineItems ?? []} /></td>
                    <td style={{ padding: "11px 12px", color: C.accent, fontFamily: "monospace", fontSize: "11px" }}>{s.orderId ?? "—"}</td>
                    <td style={{ padding: "11px 12px", color: C.dim, fontFamily: "monospace", fontSize: "11px" }}>{s.awbNumber ?? "—"}</td>
                    <td style={{ padding: "11px 12px", color: C.dim }}>{s.courier ?? "—"}</td>
                    <td style={{ padding: "11px 12px" }}><TrackingBrokenBadge broken={s.trackingBroken} /></td>
                    <td style={{ padding: "11px 12px", color: s.shippingCost ? C.ink : C.faint }}>{s.shippingCost ? inr(s.shippingCost) : "—"}</td>
                    <td style={{ padding: "11px 12px", color: C.dim, fontSize: "11px" }}>{s.expectedDelivery ? toISTDate(s.expectedDelivery) : "—"}</td>
                    <td style={{ padding: "11px 12px", color: C.faint, fontSize: "11px" }}>{s.lastSynced ? toISTDate(s.lastSynced) : "Never"}</td>
                    <td style={{ padding: "11px 12px", position: "relative" }}>
                      <button
                        onClick={() => setOpenMenu(openMenu === s.id ? null : s.id)}
                        style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: "6px", padding: "4px 10px", color: C.dim, fontSize: "12px", cursor: "pointer", display: "flex", alignItems: "center", gap: "4px" }}
                      >
                        Actions <span style={{ fontSize: "10px" }}>▾</span>
                      </button>
                      {openMenu === s.id && (
                        <div
                          style={{ position: "absolute", right: 0, top: "100%", zIndex: 20, background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "8px", minWidth: "160px", boxShadow: "0 8px 24px rgba(16, 24, 40, 0.12)", overflow: "hidden" }}
                          onMouseLeave={() => setOpenMenu(null)}
                        >
                          {!s.orderId && (
                            <button onClick={() => { setOpenMenu(null); setLinkRow({ id: s.id, name: s.shopifyOrderName ?? String(s.id) }); setLinkId(""); }} style={menuItem}>
                              Set Order ID
                            </button>
                          )}
                          {s.awbNumber && (
                            <button onClick={() => { setOpenMenu(null); showLabel(s); }} style={menuItem}>
                              Print Label
                            </button>
                          )}
                          {s.orderId && !s.pickupScheduled && s.status !== "cancelled" && (
                            <button onClick={() => { setOpenMenu(null); schedule(s); }} style={menuItem}>
                              Schedule Pickup
                            </button>
                          )}
                          {CANCELLABLE_SHIPMENT_STATUSES.has(s.status) && (
                            s.shimozoInternalId ? (
                              <button onClick={() => { setOpenMenu(null); cancel(s); }} disabled={cancellingId === s.id} style={{ ...menuItem, color: cancellingId === s.id ? C.faint : "#dc2f4a", cursor: cancellingId === s.id ? "wait" : "pointer" }}>
                                {cancellingId === s.id ? "Cancelling…" : "Cancel Order"}
                              </button>
                            ) : (
                              <div title="No Shimozo internal id yet — run Sync Shimozo first" style={{ ...menuItem, color: C.faint, cursor: "not-allowed" }}>
                                Cancel Order (no Shimozo id)
                              </div>
                            )
                          )}
                          <div style={{ borderTop: `1px solid ${C.border}` }} />
                          <button onClick={() => { setOpenMenu(null); del(s.id); }} style={{ ...menuItem, color: C.faint }}>
                            Remove Row
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!loading && total > 0 && (
          <div style={{ padding: "10px 18px", borderTop: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
            <span style={{ fontSize: "11px", color: C.faint }}>
              Page {page} of {pages} — {total} matching
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                style={{ background: C.field, border: `1px solid ${C.fieldBorder}`, borderRadius: "6px", padding: "5px 8px", fontSize: "11px", color: C.ink }}
              >
                {[25, 50, 100, 200].map((n) => <option key={n} value={n}>{n} / page</option>)}
              </select>
              <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1} style={btn(page > 1)}>Prev</button>
              <button onClick={() => setPage((p) => Math.min(pages, p + 1))} disabled={page >= pages} style={btn(page < pages)}>Next</button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
const iconBtn: React.CSSProperties = { background: "none", border: "none", cursor: "pointer", padding: "2px 5px", fontSize: "14px", lineHeight: 1 };
const menuItem: React.CSSProperties = { display: "block", width: "100%", textAlign: "left", background: "none", border: "none", padding: "9px 14px", fontSize: "12px", color: "#101a33", cursor: "pointer" };

/* ─────────────────────────── Confirmed Shipment ─────────────────────────── */
// Fulfillment queue: orders confirmed via Shopify tag COD_CONFIRMED OR 1st/2nd
// Call = Order Confirmed, that already exist in Shimozo (status "new_order" —
// no AWB, no courier) and are ready for courier assignment. Uses ONLY the
// documented v1 API (shipping-api.com, public/private-key — /api/shipmozo/
// rate-calculator, /assign-courier, /schedule-pickup, all pre-existing routes
// reused here, none of this depends on the expiring WEBPAREX_TOKEN).

interface ConfirmedOrder {
  id: number;
  order: string | null;
  orderId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  orderCreatedAt: string | null;
  lineItems: { title: string; quantity: number }[];
  paymentType: string | null;
  orderTags: string[];
  codAmount: number | null;
  orderValue: number;
  consigneePinCode: string | null;
}

interface CourierOption {
  id: number; // v1 rate-calculator's own courier_id — pass this straight to v1 assign-courier, same API end-to-end. See note below.
  name: string;
  estimated_delivery: string;
  total_charges: number;
  minimum_chargeable_weight: string;
  pickups_automatically_scheduled: string; // "YES" | "NO"
}

// Bulk-assign uses a THIRD, separate id space from CourierOption.id above —
// webparex's own courier_company_service_type_id, from the account-wide
// /customer/order/processing catalog (confirmed live 2026-08-25, read-only:
// 37 rows, e.g. id 11 = "Delhivery Surface 0.5Kg", 7 = "BlueDart Air 0.5
// KG", 55 = "Amazon ATS"). NEVER cross this id into v1 assign-courier or
// vice versa — this codebase has twice shipped a real booking bug from
// exactly that kind of id-space mixup (see the courier-id-mismatch /
// v1-id-revert history above CourierOption).
interface CourierCatalogItem {
  id: number; // courier_company_service_type_id
  courierCompanyId: number;
  name: string;
  courierType: string;
  minWeight: string;
  pickupsAutomaticallyScheduled: string;
  message: string;
  description: string;
}

// 2026-08-19: reverted the brand-name → courier_company_id substitution that
// was here (COURIER_COMPANY_ID_BY_BRAND / resolveCourierCompanyId). Root
// cause of "Courier id is not valid" turned out to be exactly THIS
// substitution — it mixed two different Shimozo APIs' incompatible id
// spaces. Per the documented v1 spec (API_Setup_Guide.pdf): assign-courier's
// courier_id must come from the SAME v1 rate-calculator call shown to the
// user — a per-service-tier id (e.g. 11 for "Delhivery Surface 0.5Kg", 7 for
// "BlueDart Air 0.5 KG"). The substituted value (webparex's PANEL
// `courier_company_id`, e.g. 2 for any Delhivery tier — Bearer-token API,
// different host, different id space entirely) is a courier-BRAND id used
// for panel-side listing/reporting, not what v1 assign-courier expects. The
// two ids only ever looked "equally plausible" because no real booking had
// been made through our v1 code path since the swap — the 300+ "successful"
// Delhivery bookings cross-referenced earlier were from the panel UI itself
// (which has its own internal booking path), not from this dashboard's API
// calls, so they never actually tested which id v1's assign-courier needs.
// The ORIGINAL "Courier service not available" failures on #2108-2114 (that
// prompted the brand-id substitution) are now understood to have been Issue
// A (missing order/update-warehouse call, fixed separately) — not a wrong
// courier_id. Use CourierOption.id (the v1 rate-calculator id) directly.

// Compact "first item ×qty (+N more)" with the full list on hover — same
// overlay pattern as CustomerNameCell/CommentCell.
function ItemsCell({ items }: { items: { title: string; quantity: number }[] }) {
  const [hover, setHover] = useState(false);
  if (items.length === 0) return <span style={{ fontSize: "11px", color: C.faint }}>—</span>;
  const first = items[0];
  const more = items.length - 1;
  return (
    <div style={{ position: "relative", display: "inline-block" }} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onClick={(e) => { e.stopPropagation(); setHover((h) => !h); }}>
      <span style={{ fontSize: "11px", color: C.dim, cursor: items.length > 1 ? "help" : "default" }}>
        {first.title} ×{first.quantity}{more > 0 ? ` (+${more} more)` : ""}
      </span>
      {hover && items.length > 1 && (
        <div style={{ position: "absolute", left: 0, top: "100%", marginTop: "4px", zIndex: 30, background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "8px", padding: "10px 12px", minWidth: "200px", maxWidth: "280px", boxShadow: "0 8px 24px rgba(16, 24, 40, 0.12)", pointerEvents: "none" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
            {items.map((li, i) => (
              <div key={i} style={{ fontSize: "11px", color: C.ink }}>{li.title} ×{li.quantity}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// Assign-courier modal — single order (shipmentIds.length===1) or bulk. Two
// ways to ship in bulk: per-order manual pick (always available), or a
// "Ship cheapest to all" shortcut once rates are loaded — both go through
// the same shipOne() call and the same confirmation guardrail.
function AssignCourierModal({ shipmentIds, ordersById, walletBalance, onClose, onShipped }: {
  shipmentIds: number[]; ordersById: Record<number, ConfirmedOrder>; walletBalance: number | null;
  onClose: () => void; onShipped: (shipmentId: number, message: string) => void;
}) {
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [warehouseId, setWarehouseId] = useState("");
  const [ratesFetched, setRatesFetched] = useState(false);
  const [fetchingRates, setFetchingRates] = useState(false);
  const [rates, setRates] = useState<Record<number, { loading: boolean; options: CourierOption[]; error?: string }>>({});
  const [shipStatus, setShipStatus] = useState<Record<number, { busy: boolean; result?: { ok: boolean; message: string } }>>({});
  const [bulk, setBulk] = useState<{ running: boolean; done: number; total: number } | null>(null);

  useEffect(() => {
    fetch("/api/shipmozo/warehouses").then((r) => r.json()).then((d) => setWarehouses((d.warehouses ?? []).filter((w: Warehouse) => w.status === "ACTIVE"))).catch(() => {});
  }, []);

  const warehouse = warehouses.find((w) => w.shipmozoId === warehouseId);

  const fetchRatesForAll = async () => {
    if (!warehouse) return;
    setFetchingRates(true);
    const next: Record<number, { loading: boolean; options: CourierOption[]; error?: string }> = {};
    for (const id of shipmentIds) next[id] = { loading: true, options: [] };
    setRates(next);
    for (const id of shipmentIds) {
      const o = ordersById[id];
      if (!o.consigneePinCode) {
        // Without a local delivery pincode the call falls back to the
        // flaky order_id-only mode (see comment below) — fail clearly
        // instead of attempting an unreliable request.
        setRates((prev) => ({ ...prev, [id]: { loading: false, options: [], error: "No local delivery pincode for this order — run Sync Shimozo, or check the order in the panel directly." } }));
        continue;
      }
      try {
        // Sending order_id at all (regardless of what else accompanies it)
        // makes Shipmozo treat this as "order_id mode" and IGNORE our
        // explicit pickup/delivery_pincode — it tries to resolve everything
        // from the order's own internal record instead, which fails with
        // "The pickup pincode field is required" for any order it hasn't
        // already associated a warehouse with server-side. Confirmed live
        // 2026-08-18 by isolating it: identical explicit params (pincode,
        // weight, dims) succeed 100% of the time with order_id OMITTED, and
        // fail on the exact same order when order_id is included — even
        // with every other field also given explicitly. So this is a pure
        // stateless quote request: no order_id, everything resolved from
        // our own local data (Shipment.consigneePinCode, captured at
        // bulk-sync time). assign-courier/schedule-pickup still use
        // order_id — this quirk is specific to rate-calculator.
        const r = await fetch("/api/shipmozo/rate-calculator", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pickup_pincode: warehouse.pincode, delivery_pincode: o.consigneePinCode,
            payment_type: o.paymentType ?? "PREPAID", shipment_type: "FORWARD",
            order_amount: o.orderValue, type_of_package: "SPS", rov_type: "ROV_OWNER",
            cod_amount: o.paymentType === "COD" ? String(o.orderValue) : "",
            weight: 500, dimensions: [{ no_of_box: "1", length: "10", width: "10", height: "10" }],
          }),
        });
        const d = await r.json();
        if (!r.ok || d.error) {
          setRates((prev) => ({ ...prev, [id]: { loading: false, options: [], error: d.error ?? "rate-calculator failed" } }));
        } else {
          setRates((prev) => ({ ...prev, [id]: { loading: false, options: Array.isArray(d.data) ? d.data : [] } }));
        }
      } catch (e) {
        setRates((prev) => ({ ...prev, [id]: { loading: false, options: [], error: e instanceof Error ? e.message : "Failed to fetch rates" } }));
      }
      await new Promise((res) => setTimeout(res, 150)); // small stagger, not a real rate-limit concern at this batch size
    }
    setFetchingRates(false);
    setRatesFetched(true);
  };

  // Courier ids that failed to assign for a given order — tracked per-order
  // so a rejected courier gets marked and the OTHER couriers in that order's
  // list stay pickable. Value is a CLASSIFICATION, not just a boolean "did
  // it fail": true = Shimozo's own message said this specific courier is
  // genuinely non-serviceable for this route; false = it failed for some
  // OTHER reason (bad courier id, transient error, warehouse issue, etc).
  // Bug found 2026-08-19 on #2119 (a real Delhi order Delhivery Surface
  // definitely serves): this used to be a plain Set, so ANY failure —
  // regardless of cause — rendered as "non-serviceable" and permanently
  // disabled that courier for the rest of the modal session. A courier-id
  // bug (or any other retryable error) would get mislabeled as a real
  // serviceability verdict. Now only a failure whose message actually
  // matches the non-serviceable pattern (see looksNonServiceable below)
  // is flagged that way; anything else reads as "booking error, retry" and
  // stays clickable.
  const [failedCouriers, setFailedCouriers] = useState<Record<number, Record<number, boolean>>>({});

  // Single-order targeted refresh after booking — NOT a full Sync Shimozo.
  // If the immediate response already carried the AWB, use it directly (0
  // extra calls). Otherwise hit /order-detail once with retryAwb=1, which
  // itself does at most 2 Shimozo calls (immediate + one retry after a short
  // delay for the AWB to land), and writes straight into this order's row.
  const refreshOneOrderAwb = async (orderId: string | null, knownAwb?: string | null): Promise<string | null> => {
    if (knownAwb) return knownAwb;
    if (!orderId) return null;
    try {
      const r = await fetch(`/api/shipmozo/order-detail/${encodeURIComponent(orderId)}?retryAwb=1`);
      const d = await r.json();
      return d?.data?.shipping_details?.awb_number ?? null;
    } catch {
      return null;
    }
  };

  // Core ship action: (1) associate the selected warehouse with the order
  // (order/update-warehouse — required, previously missing), (2) assign the
  // chosen courier, (3) schedule-pickup only if this courier doesn't
  // auto-schedule. Every step is a single atomic Shimozo call per docs — a
  // failed step either changes nothing (update-warehouse/assign-courier
  // reject cleanly) or, for a rejected assign-courier specifically, may
  // leave the warehouse association set (harmless order metadata — no AWB,
  // no wallet charge, no shipment) which the next attempt just reuses.
  // Never marks a row done unless assign-courier actually confirmed.
  const shipOne = async (shipmentId: number, courierId: number) => {
    if (shipStatus[shipmentId]?.busy) return;
    if (!warehouse) return;
    const o = ordersById[shipmentId];
    const chosen = rates[shipmentId]?.options.find((c) => c.id === courierId);
    if (!chosen) {
      setShipStatus((prev) => ({ ...prev, [shipmentId]: { busy: false, result: { ok: false, message: `Courier option no longer in the fetched rate list — re-fetch rates and try again.` } } }));
      return;
    }
    setShipStatus((prev) => ({ ...prev, [shipmentId]: { busy: true } }));
    try {
      const rw = await fetch("/api/shipmozo/warehouses", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order_id: o.orderId, warehouse_id: Number(warehouse.shipmozoId) }) });
      const dw = await rw.json();
      if (!rw.ok || dw.error) {
        setShipStatus((prev) => ({ ...prev, [shipmentId]: { busy: false, result: { ok: false, message: `Could not set pickup warehouse: ${dw.error ?? "unknown error"} — no shipment created.` } } }));
        return;
      }

      // courier_id: the SAME v1 rate-calculator id shown to the user for
      // this option (chosen.id === courierId) — not a substituted id from a
      // different API. Sent as a number, per the documented v1 spec.
      const r1 = await fetch("/api/shipmozo/assign-courier", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order_id: o.orderId, courier_id: Number(chosen.id) }) });
      const d1 = await r1.json();
      if (!r1.ok || d1.error) {
        const message: string = d1.error ?? "assign-courier failed";
        // Only Shimozo's own wording decides "non-serviceable" — a rejection
        // for any OTHER reason (wrong courier id, transient error, etc.) is
        // a booking error, not a serviceability verdict, and must stay
        // retryable rather than being permanently marked dead.
        const looksNonServiceable = /serviceable|not available|service.*not/i.test(message);
        setFailedCouriers((prev) => ({
          ...prev,
          [shipmentId]: { ...(prev[shipmentId] ?? {}), [courierId]: looksNonServiceable },
        }));
        setShipStatus((prev) => ({ ...prev, [shipmentId]: { busy: false, result: { ok: false, message: `${looksNonServiceable ? "Non-serviceable for this courier" : "Booking error"}: ${message} — no shipment was created, ${looksNonServiceable ? "try a different courier below." : "you can retry below."}` } } }));
        return;
      }
      if (chosen?.pickups_automatically_scheduled !== "YES") {
        const r2 = await fetch("/api/shipmozo/schedule-pickup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order_id: o.orderId }) });
        const d2 = await r2.json();
        if (!r2.ok || d2.error) {
          const message = `Courier assigned (${chosen?.name ?? courierId}) but pickup scheduling failed: ${d2.error ?? "unknown error"} — will retry via normal sync`;
          setShipStatus((prev) => ({ ...prev, [shipmentId]: { busy: false, result: { ok: true, message } } }));
          onShipped(shipmentId, message);
          return;
        }
        // Targeted single-order refresh (not a full Sync Shimozo) — the
        // AWB can land a moment after schedule-pickup responds, so this
        // fetches this ONE order again (retrying once if still pending)
        // and writes it straight into this row, so Shipments shows the
        // real AWB without the user having to run a full sync.
        const awb = await refreshOneOrderAwb(o.orderId, d2.data?.awb_number);
        const message = `Shipped via ${chosen?.name ?? courierId} — AWB ${awb ?? "pending"}`;
        setShipStatus((prev) => ({ ...prev, [shipmentId]: { busy: false, result: { ok: true, message } } }));
        onShipped(shipmentId, message);
      } else {
        const awb = await refreshOneOrderAwb(o.orderId);
        const message = `Shipped via ${chosen?.name ?? courierId}${awb ? ` — AWB ${awb}` : " — pickup will auto-schedule"}`;
        setShipStatus((prev) => ({ ...prev, [shipmentId]: { busy: false, result: { ok: true, message } } }));
        onShipped(shipmentId, message);
      }
    } catch (e) {
      setShipStatus((prev) => ({ ...prev, [shipmentId]: { busy: false, result: { ok: false, message: e instanceof Error ? e.message : "Ship failed" } } }));
    }
  };

  const onShipNowClick = (shipmentId: number, courier: CourierOption) => {
    const o = ordersById[shipmentId];
    if (!window.confirm(`Ship order ${o.order ?? shipmentId} via ${courier.name} (₹${courier.total_charges.toFixed(2)})? This books a real shipment and charges the Shimozo wallet. This can't be undone.`)) return;
    shipOne(shipmentId, courier.id);
  };

  const shipCheapestToAll = async () => {
    const pending = shipmentIds.filter((id) => !shipStatus[id]?.result?.ok && (rates[id]?.options.length ?? 0) > 0);
    if (pending.length === 0) return;
    if (!window.confirm(`Ship ${pending.length} order(s) with the cheapest available courier each? This books real shipments and charges the Shimozo wallet. This can't be undone.`)) return;
    setBulk({ running: true, done: 0, total: pending.length });
    for (let i = 0; i < pending.length; i++) {
      const id = pending[i];
      // Skip couriers already confirmed non-serviceable for this order —
      // cheapest-available among the REMAINING options, not blindly the
      // global cheapest again. A courier that failed for a retryable reason
      // (failedMap[id]===false, e.g. a booking error) is NOT excluded here —
      // only a genuine non-serviceable verdict (===true) permanently drops it.
      const failedMap = failedCouriers[id] ?? {};
      const cheapest = [...rates[id].options].filter((c) => failedMap[c.id] !== true).sort((a, b) => a.total_charges - b.total_charges)[0];
      if (cheapest) await shipOne(id, cheapest.id);
      setBulk({ running: true, done: i + 1, total: pending.length });
      if (i < pending.length - 1) await new Promise((res) => setTimeout(res, 300));
    }
    setBulk((p) => (p ? { ...p, running: false } : p));
  };

  const anyShipped = Object.values(shipStatus).some((s) => s.result?.ok);

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, padding: "20px" }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "12px", padding: "20px 24px", width: "640px", maxWidth: "95vw", maxHeight: "85vh", display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
          <div style={{ fontSize: "14px", fontWeight: 600, color: C.ink }}>Assign Courier — {shipmentIds.length} order{shipmentIds.length !== 1 ? "s" : ""}</div>
          <button onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", fontSize: "16px", color: C.faint }}>×</button>
        </div>
        {walletBalance != null && (
          <div style={{ fontSize: "11px", color: walletBalance < 500 ? "#dc2f4a" : C.faint, marginBottom: "12px" }}>
            Shimozo wallet balance: <strong style={{ color: walletBalance < 500 ? "#dc2f4a" : C.dim }}>{inr(walletBalance)}</strong>{walletBalance < 500 ? " — low balance, booking may fail" : ""}
          </div>
        )}

        {!ratesFetched ? (
          <div style={{ display: "flex", gap: "10px", alignItems: "flex-end", flexWrap: "wrap" }}>
            <label style={{ display: "block", flex: 1, minWidth: "220px" }}>
              <span style={{ fontSize: "11px", color: C.faint, fontWeight: 600, display: "block", marginBottom: "4px" }}>Pickup warehouse</span>
              <select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} style={inputStyle}>
                <option value="">Select…</option>
                {warehouses.map((w) => <option key={w.shipmozoId} value={w.shipmozoId}>{w.addressTitle} ({w.pincode}){w.isDefault ? " — default" : ""}</option>)}
              </select>
            </label>
            <button onClick={fetchRatesForAll} disabled={!warehouseId || fetchingRates} style={btn(!!warehouseId && !fetchingRates)}>
              {fetchingRates ? "Fetching rates…" : "Fetch Rates"}
            </button>
          </div>
        ) : (
          <>
            <div style={{ fontSize: "11px", color: C.faint, marginBottom: "10px" }}>Pickup: {warehouse?.addressTitle} ({warehouse?.pincode})</div>
            {shipmentIds.length > 1 && (
              <div style={{ marginBottom: "12px" }}>
                <button onClick={shipCheapestToAll} disabled={bulk?.running || anyPendingNone(shipmentIds, rates, shipStatus)} style={btn(!bulk?.running)}>
                  {bulk?.running ? `Shipping… (${bulk.done}/${bulk.total})` : "Ship cheapest to all remaining"}
                </button>
              </div>
            )}
          </>
        )}

        <div style={{ overflowY: "auto", flex: 1, marginTop: "10px", display: "flex", flexDirection: "column", gap: "14px" }}>
          {ratesFetched && shipmentIds.map((id) => {
            const o = ordersById[id];
            // o can go missing mid-modal: a bulk "ship cheapest to all" run
            // removes each order from the parent's list as soon as it ships
            // (onShipped filters `orders`), so a later id in this same loop
            // can already be gone from ordersById before the modal closes.
            if (!o) return null;
            const rateInfo = rates[id];
            const status = shipStatus[id];
            const failedMap = failedCouriers[id] ?? {};
            // Only a CONFIRMED success hides the courier list — a failure
            // (this courier rejected) keeps it visible so a different
            // courier can be tried without re-fetching rates. Issue B fix:
            // a Ship Now failure used to hide the whole list, forcing the
            // scary impression that the order was stuck; now it just marks
            // that one courier and leaves the rest pickable.
            const shipped = status?.result?.ok;
            return (
              <div key={id} style={{ border: `1px solid ${C.border}`, borderRadius: "8px", padding: "10px 12px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px" }}>
                  <span style={{ fontSize: "12px", fontWeight: 600, color: C.ink }}>{o.order ?? id} — {o.customerName ?? "—"}</span>
                  <span style={{ fontSize: "11px", color: C.faint }}>{o.orderValue ? inr(o.orderValue) : ""}</span>
                </div>
                {status?.result && (
                  <div style={{ fontSize: "11px", fontWeight: 600, color: status.result.ok ? "#0f9960" : "#dc2f4a", marginBottom: shipped ? 0 : "6px" }}>{status.result.message}</div>
                )}
                {shipped ? null : rateInfo?.loading ? (
                  <div style={{ fontSize: "11px", color: C.faint }}>Loading rates…</div>
                ) : rateInfo?.error ? (
                  <div style={{ fontSize: "11px", color: "#dc2f4a" }}>{rateInfo.error}</div>
                ) : rateInfo && rateInfo.options.length > 0 ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    {rateInfo.options.map((c) => {
                      // Three-way, not two-way: undefined = never tried,
                      // true = genuinely non-serviceable (Shimozo said so),
                      // false = failed for some OTHER reason — retryable,
                      // must not read as a serviceability verdict.
                      const failState = failedMap[c.id];
                      const nonServiceable = failState === true;
                      const retryable = failState === false;
                      const disabled = status?.busy || nonServiceable;
                      return (
                        <div key={c.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "11px", padding: "4px 6px", borderRadius: "5px", background: nonServiceable ? "rgba(220, 47, 74,0.06)" : retryable ? "rgba(245,158,11,0.06)" : "rgba(74, 84, 225,0.06)", opacity: nonServiceable ? 0.6 : 1 }}>
                          <span style={{ color: C.ink, flex: 1 }} title={`v1 courier_id ${c.id}`}>
                            {c.name}{nonServiceable ? " — non-serviceable" : retryable ? " — booking error, retry" : ""}
                          </span>
                          <span style={{ color: C.faint, width: "70px" }}>{c.estimated_delivery}</span>
                          <span style={{ color: C.faint, width: "70px" }}>{c.minimum_chargeable_weight}</span>
                          <span style={{ color: C.dim, width: "70px" }}>{inr(c.total_charges)}</span>
                          <button onClick={() => onShipNowClick(id, c)} disabled={disabled} style={{ ...btn(!disabled), padding: "4px 10px", fontSize: "10px" }}>
                            {status?.busy ? "…" : nonServiceable ? "Failed" : retryable ? "Retry" : "Ship Now"}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div style={{ fontSize: "11px", fontWeight: 600, color: "#b45309" }}>Non-serviceable — no courier priced this route from the selected warehouse.</div>
                )}
              </div>
            );
          })}
        </div>

        {anyShipped && <div style={{ marginTop: "10px" }}><button onClick={onClose} style={btn(true)}>Done</button></div>}
      </div>
    </div>
  );
}

function anyPendingNone(
  ids: number[],
  rates: Record<number, { loading: boolean; options: CourierOption[]; error?: string }>,
  shipStatus: Record<number, { busy: boolean; result?: { ok: boolean; message: string } }>
): boolean {
  return !ids.some((id) => !shipStatus[id]?.result?.ok && (rates[id]?.options.length ?? 0) > 0);
}

// Bulk courier assign — ONE courier, ONE webparex call for every selected
// order (POST /customer/order/bulk-assign, via /api/shipmozo/order-management/
// bulk-assign-courier). Separate infrastructure from AssignCourierModal
// above (v1 shipping-api.com, per-order loop) — that flow is left completely
// untouched; this is an additional, independent path for picking one
// courier and applying it to many orders in a single request.
// Poll cadence/timeout for the real bulk-assign result (see
// bulk-assign-status route) — webparex reports completion as a single
// activity-log row, not incremental progress, so this is a plain "keep
// checking" loop, not a percentage.
const BULK_ASSIGN_POLL_INTERVAL_MS = 3000;
const BULK_ASSIGN_MAX_POLL_ATTEMPTS = 30; // ~90s before giving up gracefully

type BulkAssignFailure = { shipmentId: number; order: string | null; reason: string };
type BulkAssignResult = {
  ok: boolean;
  message: string;
  failed: BulkAssignFailure[];
  totalRecord: number;
  validRecord: number;
  invalidRecord: number;
  timedOut?: boolean;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function BulkAssignCourierModal({ shipmentIds, ordersById, onClose, onDone }: {
  shipmentIds: number[]; ordersById: Record<number, ConfirmedOrder>; onClose: () => void; onDone: () => void;
}) {
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [pickupWarehouseId, setPickupWarehouseId] = useState("");
  const [rtoWarehouseId, setRtoWarehouseId] = useState("");
  const [couriers, setCouriers] = useState<CourierCatalogItem[]>([]);
  const [loadingCouriers, setLoadingCouriers] = useState(true);
  const [courierError, setCourierError] = useState<string | null>(null);
  const [selectedCourierId, setSelectedCourierId] = useState<number | null>(null);
  const [phase, setPhase] = useState<"idle" | "submitting" | "polling" | "done">("idle");
  const [remainingIds, setRemainingIds] = useState<number[]>(shipmentIds);
  const [result, setResult] = useState<BulkAssignResult | null>(null);
  const submitting = phase === "submitting" || phase === "polling";

  useEffect(() => {
    fetch("/api/shipmozo/warehouses").then((r) => r.json()).then((d) => setWarehouses((d.warehouses ?? []).filter((w: Warehouse) => w.status === "ACTIVE"))).catch(() => {});
    fetch("/api/shipmozo/order-management/courier-catalog").then((r) => r.json()).then((d) => {
      if (d.error) setCourierError(d.error);
      else setCouriers(d.couriers ?? []);
    }).catch((e) => setCourierError(e instanceof Error ? e.message : "Failed to load courier catalog")).finally(() => setLoadingCouriers(false));
  }, []);

  const pickupWarehouse = warehouses.find((w) => w.shipmozoId === pickupWarehouseId);
  const selectedCourier = couriers.find((c) => c.id === selectedCourierId);

  const onProceed = () => {
    if (!pickupWarehouse || !selectedCourier || remainingIds.length === 0) return;
    if (!window.confirm(`Assign ${selectedCourier.name} to ${remainingIds.length} order${remainingIds.length !== 1 ? "s" : ""}? This books real shipments and charges the Shimozo wallet. This can't be undone.`)) return;
    void submit();
  };

  // webparex's bulk-assign only reports its real result later, as a single
  // "Completed" activity-log row with valid/invalid counts (see
  // bulk-assign-status route) — this submit fires the batch, then polls that
  // route until it shows up, and only THEN treats any order as
  // succeeded/failed. It never trusts this initial response's own optimistic
  // "assigned" claim.
  const submit = async () => {
    if (!pickupWarehouse || !selectedCourier) return;
    setPhase("submitting");
    setResult(null);
    try {
      const r = await fetch("/api/shipmozo/order-management/bulk-assign-courier", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shipmentIds: remainingIds,
          courierCompanyServiceTypeId: selectedCourier.id,
          pickupAddressId: Number(pickupWarehouse.shipmozoId),
          returnAddressId: Number((rtoWarehouseId || pickupWarehouseId)),
        }),
      });
      const d = await r.json();
      const unresolved: BulkAssignFailure[] = (d.unresolved ?? []).map((u: { shipmentId: number; order: string | null; reason: string }) => ({ shipmentId: u.shipmentId, order: u.order, reason: u.reason }));
      // d.ok === false with no error = Shimozo refused the whole batch (e.g.
      // "Orders are already assigned. Please refresh the page." when even one
      // selected order was already assigned or cancelled in the panel).
      // Nothing was booked, so show that message now instead of polling ~90s
      // for a result that never comes.
      if (!r.ok || d.error || d.ok === false) {
        const refused = !d.error && d.ok === false;
        setResult({ ok: false, message: refused ? `Shimozo refused the whole batch, nothing was booked: ${d.message ?? "no reason given"}${/already assigned/i.test(d.message ?? "") ? " One or more selected orders are already assigned or cancelled in Shimozo. Close this, run Sync Shimozo, then select again." : ""}` : (d.error ?? "Bulk assign failed"), failed: unresolved, totalRecord: 0, validRecord: 0, invalidRecord: 0 });
        setPhase("done");
        return;
      }
      const targetShipmentIds: number[] = d.targetShipmentIds ?? [];
      if (targetShipmentIds.length === 0) {
        // Nothing actually got sent to webparex (every selected order failed
        // to resolve to a Shimozo internal id) — nothing to poll for.
        setResult({ ok: false, message: d.message ?? "None of the selected orders could be sent to Shimozo", failed: unresolved, totalRecord: 0, validRecord: 0, invalidRecord: 0 });
        setPhase("done");
        return;
      }
      setPhase("polling");
      await pollForResult(d.submittedAt, targetShipmentIds, unresolved);
    } catch (e) {
      setResult({ ok: false, message: e instanceof Error ? e.message : "Bulk assign request failed", failed: [], totalRecord: 0, validRecord: 0, invalidRecord: 0 });
      setPhase("done");
    }
  };

  const pollForResult = async (since: number, targetShipmentIds: number[], unresolved: BulkAssignFailure[]) => {
    for (let attempt = 0; attempt < BULK_ASSIGN_MAX_POLL_ATTEMPTS; attempt++) {
      await sleep(BULK_ASSIGN_POLL_INTERVAL_MS);
      try {
        const r = await fetch("/api/shipmozo/order-management/bulk-assign-status", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ since, expectedTotal: targetShipmentIds.length, shipmentIds: targetShipmentIds }),
        });
        const d = await r.json();
        if (d.status === "completed") {
          const failedFromBatch: BulkAssignFailure[] = (d.failed ?? []).map((f: { shipmentId: number; order: string | null }) => ({
            shipmentId: f.shipmentId, order: f.order ?? ordersById[f.shipmentId]?.order ?? null, reason: "Not assigned — likely not serviceable by this courier for that pincode",
          }));
          const failed = [...failedFromBatch, ...unresolved];
          setResult({ ok: true, message: `${d.validRecord} of ${d.totalRecord} assigned successfully${d.invalidRecord ? `, ${d.invalidRecord} failed` : ""}`, failed, totalRecord: d.totalRecord, validRecord: d.validRecord, invalidRecord: d.invalidRecord });
          setRemainingIds(failed.map((f) => f.shipmentId));
          setPhase("done");
          onDone();
          return;
        }
      } catch {
        // Transient poll error — keep trying, the loop's own max-attempts
        // cap is the real backstop.
      }
    }
    setResult({
      ok: false,
      message: "Still processing on Shimozo — taking longer than expected. Check the panel's activity log, then hit Refresh on this list.",
      failed: unresolved, totalRecord: 0, validRecord: 0, invalidRecord: 0, timedOut: true,
    });
    setPhase("done");
  };

  const retryRemaining = () => {
    setResult(null);
    setPhase("idle");
    setSelectedCourierId(null);
  };

  const assignedCount = result?.validRecord ?? 0;
  const totalAttempted = result?.totalRecord || (result ? result.failed.length : 0);
  const failedRows = result ? result.failed : [];

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, padding: "20px" }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "12px", padding: "20px 24px", width: "600px", maxWidth: "95vw", maxHeight: "85vh", display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
          <div style={{ fontSize: "14px", fontWeight: 600, color: C.ink }}>Bulk Assign Courier — {remainingIds.length} order{remainingIds.length !== 1 ? "s" : ""}</div>
          <button onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", fontSize: "16px", color: C.faint }}>×</button>
        </div>
        <div style={{ fontSize: "11px", color: C.faint, marginBottom: "12px" }}>
          One courier applied to every selected order in a single request (webparex bulk-assign). Serviceable orders book immediately; non-serviceable ones stay listed here to retry with a different courier.
        </div>

        {(phase === "submitting" || phase === "polling") && (
          <div style={{ marginBottom: "16px" }}>
            <div style={{ fontSize: "12px", fontWeight: 600, color: C.ink, marginBottom: "8px" }}>
              {phase === "submitting" ? "Sending to Shimozo…" : "Assigning couriers… Shimozo is processing this batch (usually under a minute)."}
            </div>
            <div className="indeterminate-bar-track"><div className="indeterminate-bar-fill" /></div>
            {phase === "polling" && (
              <div style={{ fontSize: "10px", color: C.faint, marginTop: "6px" }}>
                Shimozo only reports one result per batch, not per-order progress — this checks back every few seconds until it's ready.
              </div>
            )}
          </div>
        )}

        {phase === "done" && result && (
          <div style={{ marginBottom: "12px" }}>
            {!result.ok && (
              <div style={{ fontSize: "12px", fontWeight: 600, color: "#dc2f4a", background: "rgba(220, 47, 74,0.08)", borderRadius: "6px", padding: "8px 10px", marginBottom: "8px" }}>
                {result.message}
              </div>
            )}
            {result.ok && (
              <div style={{ fontSize: "12px", fontWeight: 600, color: result.invalidRecord > 0 ? "#b45309" : "#0f9960", marginBottom: "6px" }}>
                {assignedCount} of {totalAttempted} assigned successfully{failedRows.length > 0 ? `, ${failedRows.length} failed:` : "."}
              </div>
            )}
            {failedRows.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: "3px", maxHeight: "160px", overflowY: "auto", marginBottom: "8px" }}>
                {failedRows.map((row) => (
                  <div key={row.shipmentId} style={{ fontSize: "11px", color: C.dim }}>
                    <strong>{row.order ?? ordersById[row.shipmentId]?.order ?? row.shipmentId}</strong> — {row.reason}
                  </div>
                ))}
              </div>
            )}
            {remainingIds.length > 0 && (
              <button onClick={retryRemaining} style={btn(true)}>Pick a different courier for the {remainingIds.length} remaining</button>
            )}
          </div>
        )}

        {phase === "idle" && (
          <>
            <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", marginBottom: "10px" }}>
              <label style={{ display: "block", flex: 1, minWidth: "200px" }}>
                <span style={{ fontSize: "11px", color: C.faint, fontWeight: 600, display: "block", marginBottom: "4px" }}>Pickup warehouse</span>
                <select value={pickupWarehouseId} onChange={(e) => setPickupWarehouseId(e.target.value)} style={inputStyle}>
                  <option value="">Select…</option>
                  {warehouses.map((w) => <option key={w.shipmozoId} value={w.shipmozoId}>{w.addressTitle} ({w.pincode}){w.isDefault ? " — default" : ""}</option>)}
                </select>
              </label>
              <label style={{ display: "block", flex: 1, minWidth: "200px" }}>
                <span style={{ fontSize: "11px", color: C.faint, fontWeight: 600, display: "block", marginBottom: "4px" }}>RTO / return warehouse (optional)</span>
                <select value={rtoWarehouseId} onChange={(e) => setRtoWarehouseId(e.target.value)} style={inputStyle}>
                  <option value="">Same as pickup</option>
                  {warehouses.map((w) => <option key={w.shipmozoId} value={w.shipmozoId}>{w.addressTitle} ({w.pincode})</option>)}
                </select>
              </label>
            </div>
            <div style={{ fontSize: "10px", color: C.faint, marginBottom: "12px" }}>
              Delhivery: if returns should land at a different address than pickup, set an RTO warehouse explicitly — it does not fall back on its own.
            </div>

            <div style={{ fontSize: "11px", color: C.faint, fontWeight: 600, marginBottom: "6px" }}>Select courier partner:</div>
            {loadingCouriers ? (
              <div style={{ fontSize: "11px", color: C.faint }}>Loading courier catalog…</div>
            ) : courierError ? (
              <div style={{ fontSize: "11px", color: "#dc2f4a" }}>{courierError}</div>
            ) : (
              <div style={{ overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: "4px", marginBottom: "12px" }}>
                {couriers.map((c) => (
                  <label key={c.id} style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "11px", padding: "6px 8px", borderRadius: "5px", background: selectedCourierId === c.id ? "rgba(74, 84, 225,0.08)" : "transparent", cursor: "pointer" }}>
                    <input type="radio" name="bulkCourier" checked={selectedCourierId === c.id} onChange={() => setSelectedCourierId(c.id)} />
                    <span style={{ color: C.ink, flex: 1 }} title={`courier_company_service_type_id ${c.id}`}>{c.name}{c.message ? ` — ${c.message}` : ""}</span>
                    <span style={{ color: C.faint, width: "70px" }}>{c.minWeight}</span>
                    <span style={{ color: C.faint, width: "60px" }}>{c.courierType}</span>
                  </label>
                ))}
              </div>
            )}

            <button onClick={onProceed} disabled={!pickupWarehouseId || !selectedCourierId || submitting || remainingIds.length === 0} style={btn(!!pickupWarehouseId && !!selectedCourierId && !submitting)}>
              {submitting ? "Assigning…" : `Proceed — assign ${selectedCourier?.name ?? "courier"} to ${remainingIds.length} order${remainingIds.length !== 1 ? "s" : ""}`}
            </button>
          </>
        )}

        {phase === "done" && result && remainingIds.length === 0 && <div style={{ marginTop: "10px" }}><button onClick={onClose} style={btn(true)}>Done</button></div>}
      </div>
    </div>
  );
}

function ConfirmedShipmentTab() {
  const [orders, setOrders] = useState<ConfirmedOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [wallet, setWallet] = useState<{ balance: number; totalCredit: number; totalDebit: number } | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [assignIds, setAssignIds] = useState<number[] | null>(null);
  const [bulkAssignIds, setBulkAssignIds] = useState<number[] | null>(null);
  const [shipMsg, setShipMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [syncingShimozo, setSyncingShimozo] = useState(false);
  const [globalSearch, setGlobalSearch] = useState("");
  const [fOrderText, setFOrderText] = useState("");
  const [fCustomerText, setFCustomerText] = useState("");
  const [fMobileText, setFMobileText] = useState("");
  const [fPaymentType, setFPaymentType] = useState<Set<string>>(new Set());
  const [fItems, setFItems] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    const [r1, r2] = await Promise.all([
      fetch("/api/shipmozo/confirmed-shipments"),
      fetch("/api/shipmozo/wallet-balance").catch(() => null),
    ]);
    const d1 = await r1.json();
    setOrders(d1.orders ?? []);
    if (r2 && r2.ok) {
      const d2 = await r2.json();
      if (!d2.error) setWallet(d2);
    }
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!shipMsg) return;
    const t = setTimeout(() => setShipMsg(null), 6000);
    return () => clearTimeout(t);
  }, [shipMsg]);

  const ordersById = useMemo(() => Object.fromEntries(orders.map((o) => [o.id, o])), [orders]);
  const distinctPaymentType = useMemo(() => [...new Set(orders.map((o) => paymentTypeLabel(o.paymentType, o.orderTags) || NONE_VALUE))].sort(), [orders]);
  const distinctItems = useMemo(() => [...new Set(orders.flatMap((o) => o.lineItems.map((li) => li.title)))].sort(), [orders]);

  const globalSearchLower = globalSearch.trim().toLowerCase();
  const filtered = useMemo(() => orders.filter((o) => {
    if (globalSearchLower) {
      const hay = [o.customerName, o.customerPhone, o.order, o.orderId].filter(Boolean).join(" ").toLowerCase();
      if (!hay.includes(globalSearchLower)) return false;
    }
    if (fOrderText && !(o.order ?? "").toLowerCase().includes(fOrderText.toLowerCase())) return false;
    if (fCustomerText && !(o.customerName ?? "").toLowerCase().includes(fCustomerText.toLowerCase())) return false;
    if (fMobileText && !(o.customerPhone ?? "").toLowerCase().includes(fMobileText.toLowerCase())) return false;
    if (fPaymentType.size && !fPaymentType.has(paymentTypeLabel(o.paymentType, o.orderTags) || NONE_VALUE)) return false;
    if (fItems.size && !o.lineItems.some((li) => fItems.has(li.title))) return false;
    return true;
  }), [orders, globalSearchLower, fOrderText, fCustomerText, fMobileText, fPaymentType, fItems]);

  const toggleSelect = (id: number) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  // Only ticked rows that are still on screen count. A row ticked earlier and
  // then hidden by a filter (or gone after a refresh) used to stay in
  // `selected`, so the Assign buttons showed a bigger number than the ticks
  // you could see, and those hidden orders were sent to Shimozo too.
  const selectedIds = useMemo(() => filtered.filter((o) => selected.has(o.id)).map((o) => o.id), [filtered, selected]);
  const allShownSelected = filtered.length > 0 && selectedIds.length === filtered.length;
  const toggleSelectAll = () => setSelected(allShownSelected ? new Set() : new Set(filtered.map((o) => o.id)));

  // Called by AssignCourierModal right after a booking succeeds. Wrapped in
  // try/catch so any bug here surfaces as a toast instead of crashing the
  // page — this used to crash to a full "This page couldn't load" error
  // because the modal, still open, went on rendering the just-shipped id
  // against ordersById after this filter dropped it (see the `if (!o) return
  // null` guard in AssignCourierModal's render, added for the same reason).
  const onShipped = (shipmentId: number, message: string) => {
    try {
      setOrders((prev) => prev.filter((o) => o.id !== shipmentId));
      setSelected((prev) => { const next = new Set(prev); next.delete(shipmentId); return next; });
      setShipMsg({ kind: "ok", text: message });
      // Single-order "Assign Courier" flow: close the popup and refresh the
      // list from the server now that its one order is done. Bulk "ship
      // cheapest to all" runs stay open (list is already kept live via the
      // filter above) until the user hits Done.
      if (assignIds && assignIds.length === 1 && assignIds[0] === shipmentId) {
        setAssignIds(null);
        load();
      }
    } catch (e) {
      setShipMsg({ kind: "err", text: e instanceof Error ? e.message : "Post-booking update failed — order may still have shipped, check the panel." });
    }
  };

  const closeModal = () => { setAssignIds(null); load(); };

  // Same underlying sync as the Shipments tab's "Sync Shimozo" button
  // (POST /api/shipmozo/shipments/sync) — lets the user sync right here after
  // assigning couriers, without navigating back to Shipments.
  const syncShimozo = async () => {
    setSyncingShimozo(true);
    setShipMsg(null);
    try {
      const r = await fetch("/api/shipmozo/shipments/sync", { method: "POST" });
      const d = await r.json();
      if (d.error === "not_configured") setShipMsg({ kind: "err", text: d.message ?? "Webparex token not configured — set WEBPAREX_TOKEN" });
      else if (d.error) setShipMsg({ kind: "err", text: d.message ?? d.error });
      else {
        const secs = (d.elapsedMs / 1000).toFixed(1);
        setShipMsg({ kind: "ok", text: `Synced ${d.synced}, skipped ${d.skippedTerminal} (delivered/cancelled), ${d.notFound} not in Shimozo yet${d.failed ? `, ${d.failed} failed` : ""} — ${d.apiCalls} calls, ${secs}s` });
        await load();
      }
    } finally {
      setSyncingShimozo(false);
    }
  };

  return (
    <>
      <div style={{ background: "#f1eeff", border: `1px solid #d6dbe6`, borderRadius: "8px", padding: "10px 14px", marginBottom: "14px", fontSize: "12px", color: "#7c3aed" }}>
        Orders confirmed via Shopify tag COD_CONFIRMED, or 1st/2nd Call = Order Confirmed, that are already in Shimozo but have no courier assigned yet. Assign Courier books a real shipment against the documented v1 API — public/private key only, no dependency on the panel token.
      </div>

      {shipMsg && <Note kind={shipMsg.kind}>{shipMsg.text}</Note>}

      <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "10px", marginBottom: "14px", alignItems: "center" }}>
        <StatCard label="Shimozo Wallet Balance" value={wallet ? inr(wallet.balance) : "—"} color={wallet && wallet.balance < 500 ? "#dc2f4a" : "#0f9960"} />
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          {selectedIds.length > 0 && (
            <>
              <button onClick={() => setAssignIds(selectedIds)} style={btn(true)}>Assign Courier ({selectedIds.length} selected)</button>
              <button onClick={() => setBulkAssignIds(selectedIds)} style={btn(true)}>Bulk Assign Courier ({selectedIds.length} selected)</button>
            </>
          )}
          <button onClick={syncShimozo} disabled={syncingShimozo} style={btn(!syncingShimozo)}>{syncingShimozo ? "Syncing…" : "Sync Shimozo"}</button>
          <button onClick={load} disabled={loading} style={btn(!loading)}>{loading ? "Loading…" : "Refresh"}</button>
        </div>
      </div>

      <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", overflow: "hidden" }}>
        <div style={{ padding: "14px 18px", borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
          <span style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>Confirmed &amp; Unshipped</span>
          <div style={{ position: "relative" }}>
            <input value={globalSearch} onChange={(e) => setGlobalSearch(e.target.value)} placeholder="Search name, mobile, order…" style={{ ...inputStyle, width: "240px", padding: "7px 26px 7px 10px" }} />
            {globalSearch && (
              <button onClick={() => setGlobalSearch("")} title="Clear search" style={{ position: "absolute", right: "6px", top: "50%", transform: "translateY(-50%)", background: "none", border: "none", color: C.faint, cursor: "pointer", fontSize: "13px" }}>✕</button>
            )}
          </div>
        </div>
        {loading ? (
          <div style={{ padding: "32px", textAlign: "center", color: C.faint }}>Loading…</div>
        ) : filtered.length === 0 ? (
          <div style={{ padding: "32px", textAlign: "center", color: C.faint }}>{orders.length === 0 ? "No confirmed, unshipped orders right now." : "No orders match the current filters."}</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                  <th style={{ padding: "10px 12px" }}><input type="checkbox" checked={allShownSelected} onChange={toggleSelectAll} /></th>
                  {["Order", "Customer", "Mobile", "Items", "Type", "Order Value", "Pincode", "Action"].map((h) => (
                    <th key={h} style={{ padding: "10px 12px", textAlign: "left", color: C.faint, fontWeight: 600, whiteSpace: "nowrap" }}>{h}</th>
                  ))}
                </tr>
                <tr style={{ borderBottom: `1px solid ${C.border}`, background: "rgba(74, 84, 225,0.04)" }}>
                  <td />
                  <td style={{ padding: "6px 12px" }}><TextColumnFilter value={fOrderText} onChange={setFOrderText} placeholder="Filter…" /></td>
                  <td style={{ padding: "6px 12px" }}><TextColumnFilter value={fCustomerText} onChange={setFCustomerText} placeholder="Filter…" /></td>
                  <td style={{ padding: "6px 12px" }}><TextColumnFilter value={fMobileText} onChange={setFMobileText} placeholder="Filter…" /></td>
                  <td style={{ padding: "6px 12px", minWidth: "150px" }}><ItemMultiSearchFilter options={distinctItems} selected={fItems} onChange={setFItems} /></td>
                  <td style={{ padding: "6px 12px", minWidth: "100px" }}><MultiSelectFilter options={distinctPaymentType} selected={fPaymentType} onChange={setFPaymentType} /></td>
                  <td /><td /><td />
                </tr>
              </thead>
              <tbody>
                {filtered.map((o) => {
                  const totalQty = o.lineItems.reduce((sum, li) => sum + li.quantity, 0);
                  return (
                  <tr key={o.id} style={{ borderBottom: `1px solid ${C.border}` }}>
                    <td style={{ padding: "11px 12px" }}><input type="checkbox" checked={selected.has(o.id)} onChange={() => toggleSelect(o.id)} /></td>
                    <td style={{ padding: "11px 12px", color: C.ink, fontWeight: 600 }}>{o.order ?? "—"}</td>
                    <td style={{ padding: "11px 12px", color: C.dim }}>{o.customerName ?? "—"}</td>
                    <td style={{ padding: "11px 12px" }}>
                      <div style={{ color: C.dim, fontFamily: "monospace", fontSize: "11px" }}>{o.customerPhone ?? "—"}</div>
                      {totalQty > 0 && (
                        <span style={{ display: "inline-block", marginTop: "3px", fontSize: "9px", fontWeight: 600, padding: "1px 6px", borderRadius: "8px", background: "rgba(100,116,139,0.12)", color: C.faint }}>
                          {totalQty} {totalQty === 1 ? "item" : "items"}
                        </span>
                      )}
                    </td>
                    <td style={{ padding: "11px 12px" }}><ItemsCell items={o.lineItems} /></td>
                    <td style={{ padding: "11px 12px" }}>
                      {o.paymentType && (
                        <span style={{ fontSize: "10px", fontWeight: 600, padding: "2px 7px", borderRadius: "10px",
                          background: o.paymentType === "COD" ? "rgba(245,158,11,0.15)" : "rgba(74, 84, 225,0.15)",
                          color: o.paymentType === "COD" ? "#b45309" : "#6366f1" }}>
                          {paymentTypeLabel(o.paymentType, o.orderTags)}
                        </span>
                      )}
                    </td>
                    <td style={{ padding: "11px 12px", color: C.ink }}>{inr(o.orderValue)}</td>
                    <td style={{ padding: "11px 12px", color: C.dim, fontFamily: "monospace", fontSize: "11px" }}>{o.consigneePinCode ?? "—"}</td>
                    <td style={{ padding: "11px 12px" }}>
                      <button onClick={() => setAssignIds([o.id])} style={{ ...menuItem, width: "auto", display: "inline-block", border: `1px solid ${C.border}`, borderRadius: "6px", padding: "4px 10px", color: "#4a54e1" }}>
                        Assign Courier
                      </button>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {assignIds && <AssignCourierModal shipmentIds={assignIds} ordersById={ordersById} walletBalance={wallet?.balance ?? null} onClose={closeModal} onShipped={onShipped} />}
      {bulkAssignIds && (
        <BulkAssignCourierModal
          shipmentIds={bulkAssignIds}
          ordersById={ordersById}
          onClose={() => setBulkAssignIds(null)}
          onDone={load}
        />
      )}
    </>
  );
}

/* ─────────────────────────── Create Order ─────────────────────────── */

function CreateOrderTab() {
  const [f, setF] = useState({
    order_id: "", shopify_order_name: "", order_date: new Date().toISOString().slice(0, 10),
    consignee_name: "", consignee_phone: "", consignee_email: "",
    consignee_address_line_one: "", consignee_address_line_two: "",
    consignee_pin_code: "", consignee_city: "", consignee_state: "",
    product_name: "", product_qty: "1", unit_price: "",
    payment_type: "PREPAID", cod_amount: "",
    weight: "", length: "", width: "", height: "", warehouse_id: "",
  });
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));

  useEffect(() => { fetch("/api/shipmozo/warehouses").then((r) => r.json()).then((d) => setWarehouses(d.warehouses ?? [])).catch(() => {}); }, []);

  const submit = async () => {
    setBusy(true); setMsg(null);
    const body = {
      order_id: f.order_id, shopify_order_name: f.shopify_order_name || undefined, order_date: f.order_date,
      consignee_name: f.consignee_name, consignee_phone: Number(f.consignee_phone), consignee_email: f.consignee_email || undefined,
      consignee_address_line_one: f.consignee_address_line_one, consignee_address_line_two: f.consignee_address_line_two || undefined,
      consignee_pin_code: Number(f.consignee_pin_code), consignee_city: f.consignee_city, consignee_state: f.consignee_state,
      product_detail: [{ name: f.product_name, quantity: Number(f.product_qty), unit_price: Number(f.unit_price), product_category: "Other" }],
      payment_type: f.payment_type, cod_amount: f.payment_type === "COD" ? f.cod_amount : "",
      weight: Number(f.weight), length: Number(f.length), width: Number(f.width), height: Number(f.height),
      warehouse_id: f.warehouse_id,
    };
    const r = await fetch("/api/shipmozo/push-order", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json();
    if (d.error) setMsg({ kind: "err", text: d.error }); else setMsg({ kind: "ok", text: `Order pushed — ${d.data?.order_id ?? f.order_id}` });
    setBusy(false);
  };

  const grid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "12px" };
  return (
    <>
      <Card title="Order">
        <div className="grid-stack-mobile" style={grid}>
          <Field label="Order ID *" value={f.order_id} onChange={(e) => set("order_id", e.target.value)} placeholder="matches website order id" />
          <Field label="Shopify Order #" value={f.shopify_order_name} onChange={(e) => set("shopify_order_name", e.target.value)} placeholder="#1363" />
          <Field label="Order Date *" type="date" value={f.order_date} onChange={(e) => set("order_date", e.target.value)} />
        </div>
      </Card>
      <Card title="Consignee">
        <div className="grid-stack-mobile" style={grid}>
          <Field label="Name *" value={f.consignee_name} onChange={(e) => set("consignee_name", e.target.value)} />
          <Field label="Phone *" value={f.consignee_phone} onChange={(e) => set("consignee_phone", e.target.value)} />
          <Field label="Email" value={f.consignee_email} onChange={(e) => set("consignee_email", e.target.value)} />
          <Field label="Address line 1 *" value={f.consignee_address_line_one} onChange={(e) => set("consignee_address_line_one", e.target.value)} />
          <Field label="Address line 2" value={f.consignee_address_line_two} onChange={(e) => set("consignee_address_line_two", e.target.value)} />
          <Field label="Pincode *" value={f.consignee_pin_code} onChange={(e) => set("consignee_pin_code", e.target.value)} />
          <Field label="City *" value={f.consignee_city} onChange={(e) => set("consignee_city", e.target.value)} />
          <Field label="State *" value={f.consignee_state} onChange={(e) => set("consignee_state", e.target.value)} />
        </div>
      </Card>
      <Card title="Product & Shipment">
        <div className="grid-stack-mobile" style={grid}>
          <Field label="Product name *" value={f.product_name} onChange={(e) => set("product_name", e.target.value)} />
          <Field label="Quantity *" value={f.product_qty} onChange={(e) => set("product_qty", e.target.value)} />
          <Field label="Unit price *" value={f.unit_price} onChange={(e) => set("unit_price", e.target.value)} />
          <label style={{ display: "block" }}>
            <span style={{ fontSize: "11px", color: C.faint, fontWeight: 600, display: "block", marginBottom: "4px" }}>Payment *</span>
            <select value={f.payment_type} onChange={(e) => set("payment_type", e.target.value)} style={inputStyle}>
              <option value="PREPAID">PREPAID</option><option value="COD">COD</option>
            </select>
          </label>
          {f.payment_type === "COD" && <Field label="COD amount" value={f.cod_amount} onChange={(e) => set("cod_amount", e.target.value)} />}
          <label style={{ display: "block" }}>
            <span style={{ fontSize: "11px", color: C.faint, fontWeight: 600, display: "block", marginBottom: "4px" }}>Warehouse *</span>
            <select value={f.warehouse_id} onChange={(e) => set("warehouse_id", e.target.value)} style={inputStyle}>
              <option value="">Select…</option>
              {warehouses.map((w) => <option key={w.id} value={w.shipmozoId}>{w.addressTitle}{w.isDefault ? " (default)" : ""}</option>)}
            </select>
          </label>
          <Field label="Weight (g) *" value={f.weight} onChange={(e) => set("weight", e.target.value)} />
          <Field label="Length (cm) *" value={f.length} onChange={(e) => set("length", e.target.value)} />
          <Field label="Width (cm) *" value={f.width} onChange={(e) => set("width", e.target.value)} />
          <Field label="Height (cm) *" value={f.height} onChange={(e) => set("height", e.target.value)} />
        </div>
        <div style={{ marginTop: "14px", display: "flex", alignItems: "center", gap: "12px" }}>
          <button onClick={submit} disabled={busy || !f.order_id} style={btn(!busy && !!f.order_id)}>{busy ? "Pushing…" : "Push Order to Shipmozo"}</button>
        </div>
        {msg && <Note kind={msg.kind}>{msg.text}</Note>}
      </Card>
    </>
  );
}

/* ─────────────────────────── Rate & Serviceability ─────────────────────────── */

interface Courier { courier_id?: number; id?: number; courier_name?: string; name?: string; rate?: number; total_charges?: number; }

function RateTab() {
  const [f, setF] = useState({ pickup_pincode: "", delivery_pincode: "", payment_type: "PREPAID", order_amount: "1000", weight: "500", length: "10", width: "10", height: "10", cod_amount: "" });
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  const [serv, setServ] = useState<null | boolean>(null);
  const [rates, setRates] = useState<Courier[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const check = async () => {
    setErr(""); setServ(null);
    const r = await fetch("/api/shipmozo/pincode-serviceability", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pickup_pincode: Number(f.pickup_pincode), delivery_pincode: Number(f.delivery_pincode) }) });
    const d = await r.json();
    if (d.error) setErr(d.error); else setServ(d.serviceable);
  };

  const calc = async () => {
    setBusy(true); setErr(""); setRates([]);
    const body = {
      pickup_pincode: Number(f.pickup_pincode), delivery_pincode: Number(f.delivery_pincode),
      payment_type: f.payment_type, shipment_type: "FORWARD", order_amount: Number(f.order_amount),
      type_of_package: "SPS", rov_type: "ROV_OWNER", cod_amount: f.payment_type === "COD" ? f.cod_amount : "",
      weight: Number(f.weight), dimensions: [{ no_of_box: "1", length: f.length, width: f.width, height: f.height }],
    };
    const r = await fetch("/api/shipmozo/rate-calculator", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json();
    if (d.error) setErr(d.error);
    else {
      const list = Array.isArray(d.data) ? d.data : (d.data?.couriers ?? d.data?.data ?? []);
      setRates(Array.isArray(list) ? list : []);
    }
    setBusy(false);
  };

  const grid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "12px" };
  return (
    <>
      <Card title="Pincodes & Package">
        <div className="grid-stack-mobile" style={grid}>
          <Field label="Pickup pincode *" value={f.pickup_pincode} onChange={(e) => set("pickup_pincode", e.target.value)} />
          <Field label="Delivery pincode *" value={f.delivery_pincode} onChange={(e) => set("delivery_pincode", e.target.value)} />
          <label style={{ display: "block" }}>
            <span style={{ fontSize: "11px", color: C.faint, fontWeight: 600, display: "block", marginBottom: "4px" }}>Payment</span>
            <select value={f.payment_type} onChange={(e) => set("payment_type", e.target.value)} style={inputStyle}>
              <option value="PREPAID">PREPAID</option><option value="COD">COD</option>
            </select>
          </label>
          <Field label="Order amount" value={f.order_amount} onChange={(e) => set("order_amount", e.target.value)} />
          <Field label="Weight (g)" value={f.weight} onChange={(e) => set("weight", e.target.value)} />
          <Field label="Length (cm)" value={f.length} onChange={(e) => set("length", e.target.value)} />
          <Field label="Width (cm)" value={f.width} onChange={(e) => set("width", e.target.value)} />
          <Field label="Height (cm)" value={f.height} onChange={(e) => set("height", e.target.value)} />
        </div>
        <div style={{ marginTop: "14px", display: "flex", gap: "10px" }}>
          <button onClick={check} style={btn(true)}>Check Serviceability</button>
          <button onClick={calc} disabled={busy} style={btn(!busy)}>{busy ? "Calculating…" : "Calculate Rates"}</button>
        </div>
        {serv !== null && <Note kind={serv ? "ok" : "err"}>{serv ? "✓ Serviceable between these pincodes" : "✗ Not serviceable"}</Note>}
        {err && <Note kind="err">{err}</Note>}
      </Card>

      {rates.length > 0 && (
        <Card title={`Courier Rates (${rates.length})`}>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
              <thead><tr style={{ borderBottom: `1px solid ${C.border}` }}>{["Courier", "Courier ID", "Rate"].map((h) => <th key={h} style={{ padding: "8px 12px", textAlign: "left", color: C.faint, fontWeight: 600 }}>{h}</th>)}</tr></thead>
              <tbody>
                {rates.map((c, i) => (
                  <tr key={i} style={{ borderBottom: `1px solid ${C.border}` }}>
                    <td style={{ padding: "9px 12px", color: C.ink }}>{c.courier_name ?? c.name ?? "—"}</td>
                    <td style={{ padding: "9px 12px", color: C.accent, fontFamily: "monospace" }}>{c.courier_id ?? c.id ?? "—"}</td>
                    <td style={{ padding: "9px 12px", color: C.ink }}>{c.rate != null || c.total_charges != null ? inr(Number(c.rate ?? c.total_charges)) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}

/* ─────────────────────────── Warehouses ─────────────────────────── */

function WarehousesTab() {
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [loading, setLoading] = useState(true);
  const [f, setF] = useState({ address_title: "", name: "", phone: "", email: "", address_line_one: "", address_line_two: "", pin_code: "" });
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await fetch("/api/shipmozo/warehouses");
    const d = await r.json();
    setWarehouses(d.warehouses ?? []);
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  const create = async () => {
    setBusy(true); setMsg(null);
    const body = { address_title: f.address_title, name: f.name || undefined, phone: f.phone ? Number(f.phone) : undefined, email: f.email || undefined, address_line_one: f.address_line_one, address_line_two: f.address_line_two || undefined, pin_code: Number(f.pin_code) };
    const r = await fetch("/api/shipmozo/warehouses", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json();
    if (d.error) setMsg({ kind: "err", text: d.error });
    else { setMsg({ kind: "ok", text: `Warehouse created — id ${d.warehouseId}` }); setF({ address_title: "", name: "", phone: "", email: "", address_line_one: "", address_line_two: "", pin_code: "" }); await load(); }
    setBusy(false);
  };

  const grid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "12px" };
  return (
    <>
      <Card title="Warehouses" right={<button onClick={load} style={btn(true)}>Refresh</button>}>
        {loading ? <div style={{ color: C.faint, fontSize: "12px" }}>Loading…</div> : warehouses.length === 0 ? (
          <div style={{ color: C.faint, fontSize: "12px" }}>No warehouses. Create one below.</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
              <thead><tr style={{ borderBottom: `1px solid ${C.border}` }}>{["Title", "ID", "Contact", "Pincode", "City/State", "Default", "Status"].map((h) => <th key={h} style={{ padding: "8px 12px", textAlign: "left", color: C.faint, fontWeight: 600 }}>{h}</th>)}</tr></thead>
              <tbody>
                {warehouses.map((w) => (
                  <tr key={w.id} style={{ borderBottom: `1px solid ${C.border}` }}>
                    <td style={{ padding: "9px 12px", color: C.ink, fontWeight: 600 }}>{w.addressTitle}</td>
                    <td style={{ padding: "9px 12px", color: C.accent, fontFamily: "monospace" }}>{w.shipmozoId}</td>
                    <td style={{ padding: "9px 12px", color: C.dim }}>{w.name ?? "—"}</td>
                    <td style={{ padding: "9px 12px", color: C.dim }}>{w.pincode}</td>
                    <td style={{ padding: "9px 12px", color: C.dim }}>{[w.city, w.state].filter(Boolean).join(", ") || "—"}</td>
                    <td style={{ padding: "9px 12px" }}>{w.isDefault ? <span style={{ color: "#0f9960" }}>✓</span> : ""}</td>
                    <td style={{ padding: "9px 12px", color: w.status === "ACTIVE" ? "#0f9960" : C.faint }}>{w.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Create Warehouse">
        <div className="grid-stack-mobile" style={grid}>
          <Field label="Address title * (unique)" value={f.address_title} onChange={(e) => set("address_title", e.target.value)} />
          <Field label="Name" value={f.name} onChange={(e) => set("name", e.target.value)} />
          <Field label="Phone" value={f.phone} onChange={(e) => set("phone", e.target.value)} />
          <Field label="Email" value={f.email} onChange={(e) => set("email", e.target.value)} />
          <Field label="Address line 1 *" value={f.address_line_one} onChange={(e) => set("address_line_one", e.target.value)} />
          <Field label="Address line 2" value={f.address_line_two} onChange={(e) => set("address_line_two", e.target.value)} />
          <Field label="Pincode *" value={f.pin_code} onChange={(e) => set("pin_code", e.target.value)} />
        </div>
        <div style={{ marginTop: "14px" }}>
          <button onClick={create} disabled={busy || !f.address_title || !f.address_line_one || !f.pin_code} style={btn(!busy && !!f.address_title && !!f.address_line_one && !!f.pin_code)}>{busy ? "Creating…" : "Create Warehouse"}</button>
        </div>
        {msg && <Note kind={msg.kind}>{msg.text}</Note>}
      </Card>
    </>
  );
}

/* ─────────────────────────── RTO ─────────────────────────── */
// Rebuilt 2026-08-19 — the RTO set is now the SAME passbook rule as P&L's
// RTO Deductions (see /api/shipmozo/rto/list — narration-matched, net of
// refunds, deduped by order, dated by earliest txnDate), not a local
// Shipment.status filter. The two counts drifted before (235 here vs 189 in
// P&L) because this tab was a different source AND a different date basis
// (status-update date vs passbook charge date) — now both ties by
// construction. Everything else (customer, AWB, courier, current status,
// return reason) is per-order ENRICHMENT joined onto that passbook set, not
// a separate count.

interface RtoRow {
  trackingId: string;
  order: string | null;
  customerName: string | null;
  customerPhone: string | null;
  awb: string | null;
  courier: string | null;
  paymentType: string | null;
  codAmount: number | null;
  status: string | null;
  rtoDelivered: boolean;
  returnReasonId: number | null;
  customerRequest: string | null;
  reasonComment: string | null;
  eventDate: string;
  synced: boolean;
  orderValue: number;
}

function RTOTab({ dateFrom, dateTo }: { dateFrom: string; dateTo: string }) {
  const [reasons, setReasons] = useState<{ id: number; title: string }[]>([]);
  const [f, setF] = useState({
    order_id: "", order_date: new Date().toISOString().slice(0, 10),
    pickup_name: "", pickup_phone: "", pickup_address_line_one: "", pickup_address_line_two: "",
    pickup_pin_code: "", pickup_city: "", pickup_state: "",
    product_name: "", product_qty: "1", unit_price: "",
    payment_type: "PREPAID", weight: "", length: "", width: "", height: "",
    return_reason_id: "", customer_request: "REFUND", reason_comment: "",
  });
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => { fetch("/api/shipmozo/return-reasons").then((r) => r.json()).then((d) => setReasons(d.reasons ?? [])).catch(() => {}); }, []);

  // ── RTO list: passbook-driven set (see /api/shipmozo/rto/list), shared
  // module date range, reason filter on top ────────────────────────────
  const [rows, setRows] = useState<RtoRow[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listErr, setListErr] = useState("");
  const [reasonFilter, setReasonFilter] = useState<string>("all"); // "all" | "none" | reasonId

  const loadList = useCallback(async () => {
    if (!dateFrom || !dateTo) return; // shared range not resolved yet (first paint) — wait rather than double-fetch
    setListLoading(true); setListErr("");
    try {
      const r = await fetch(`/api/shipmozo/rto/list?${new URLSearchParams({ dateFrom, dateTo }).toString()}`);
      const d = await r.json();
      if (!d.ok) setListErr(d.error ?? "Failed to load RTO list");
      else setRows(d.rows ?? []);
    } catch (e) {
      setListErr(e instanceof Error ? e.message : "Failed to load RTO list");
    }
    setListLoading(false);
  }, [dateFrom, dateTo]);
  useEffect(() => { loadList(); }, [loadList]);

  // Reason enrichment — same tracking fetch + refusal-phrase matching as NDR
  // Comments (fetchNdrTrackingBulk / REFUSAL_PHRASES in app/api/shipmozo/ndr.ts),
  // reused via the same /api/shipmozo/ndr/track endpoint, not rebuilt. The
  // passbook set is small (~7-250 orders) so this fetches once whenever the
  // list (re)loads — pooled + cached server-side, same as NDR.
  const [tracking, setTracking] = useState<Record<string, NdrTracking>>({});
  const [trackingLoading, setTrackingLoading] = useState(false);
  useEffect(() => {
    const awbs = rows.map((r) => r.awb).filter((a): a is string => Boolean(a));
    if (awbs.length === 0) { setTracking({}); return; }
    setTrackingLoading(true);
    fetch("/api/shipmozo/ndr/track", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ awbs }) })
      .then((r) => r.json())
      .then((d) => { if (d.ok) setTracking(d.data ?? {}); })
      .catch(() => {})
      .finally(() => setTrackingLoading(false));
  }, [rows]);

  const reasonTitle = useMemo(() => {
    const m: Record<number, string> = {};
    reasons.forEach((r) => { m[r.id] = r.title; });
    return m;
  }, [reasons]);

  const returns = useMemo(() => rows.filter((row) => {
    if (reasonFilter === "all") return true;
    if (reasonFilter === "none") return row.returnReasonId == null;
    return String(row.returnReasonId) === reasonFilter;
  }), [rows, reasonFilter]);

  function originStatus(row: RtoRow): { label: string; color: string } {
    if (row.status === "rto") {
      return row.rtoDelivered
        ? { label: "Delivered to Origin", color: "#0f9960" }
        : { label: "Still In Transit", color: "#2563eb" };
    }
    if (row.status === "return_initiated") return { label: "Return Initiated", color: "#b45309" };
    return { label: row.synced ? "Other" : "Not Synced Yet", color: C.faint };
  }

  const submit = async () => {
    setBusy(true); setMsg(null);
    const body = {
      order_id: f.order_id, order_date: f.order_date,
      pickup_name: f.pickup_name, pickup_phone: Number(f.pickup_phone),
      pickup_address_line_one: f.pickup_address_line_one, pickup_address_line_two: f.pickup_address_line_two || undefined,
      pickup_pin_code: Number(f.pickup_pin_code), pickup_city: f.pickup_city, pickup_state: f.pickup_state,
      product_detail: [{ name: f.product_name, quantity: Number(f.product_qty), unit_price: Number(f.unit_price), product_category: "Other" }],
      payment_type: f.payment_type, weight: Number(f.weight), length: Number(f.length), width: Number(f.width), height: Number(f.height),
      return_reason_id: Number(f.return_reason_id), customer_request: f.customer_request, reason_comment: f.reason_comment || undefined,
    };
    const r = await fetch("/api/shipmozo/push-return-order", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json();
    if (d.error) setMsg({ kind: "err", text: d.error }); else setMsg({ kind: "ok", text: `Return pushed — ${d.data?.order_id ?? f.order_id}` });
    setBusy(false);
  };

  const grid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "12px" };
  // No "Return Initiated" bucket — the passbook only contains orders already
  // CHARGED the RTO fee, which by definition means they're past that stage
  // (in-transit-back or delivered-to-origin). Any status that isn't "rto"
  // (including a stray return_initiated, or no local sync yet) is unusual
  // for this set and folds into "Other", not a dedicated tile.
  const deliveredToOriginCount = returns.filter((r) => r.status === "rto" && r.rtoDelivered).length;
  const inTransitCount = returns.filter((r) => r.status === "rto" && !r.rtoDelivered).length;
  const otherCount = returns.length - deliveredToOriginCount - inTransitCount;
  // Order Value Lost — SAME logic as P&L's RTO Revenue Reversal (full RTO
  // set, all payment types, ₹700 fallback baked into orderValue server-side)
  // so this ties to that P&L figure for the same range. Deliberately NOT
  // COD-only: P&L's RTO Revenue Reversal sums every RTO'd order's selling
  // price regardless of payment type, and matching that figure was the
  // explicit ask — a COD-only number would be smaller and wouldn't tie.
  const valueLost = returns.reduce((a, r) => a + r.orderValue, 0);

  return (
    <>
      <Card
        title="RTO"
        right={
          <select value={reasonFilter} onChange={(e) => setReasonFilter(e.target.value)} style={{ ...inputStyle, width: "auto" }}>
            <option value="all">All reasons</option>
            <option value="none">No reason recorded</option>
            {reasons.map((r) => <option key={r.id} value={String(r.id)}>{r.title}</option>)}
          </select>
        }
      >
        <div style={{ fontSize: "11px", color: C.faint }}>
          RTO set = Shimozo wallet passbook &quot;Order RTO amount Deducted&quot; rows (net of refunds, deduped by order, earliest txnDate) — same rule as P&amp;L&apos;s RTO Deductions, so this Total ties to P&amp;L exactly for the same range. Dated by passbook RTO date (day the RTO was charged/initiated) — matches P&amp;L, not the return&apos;s last status update. Driven by the date range set at the top of Shipping. The passbook itself carries no reason — the Reason column is enriched from courier tracking scans (same refusal/cancellation phrase-matching as NDR Comments): a matched phrase shows directly, otherwise &quot;Check&quot; — hover either to read the full scan timeline. The reason FILTER above still only covers orders manually logged via &quot;Push Return Order&quot; below (rare for ordinary RTOs).
        </div>
      </Card>

      <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "10px", marginBottom: "10px" }}>
        <StatCard label="Total RTO" value={returns.length} color="#dc2f4a" />
        <StatCard label="Delivered to Origin" value={deliveredToOriginCount} color="#0f9960" />
        <StatCard label="Still In Transit" value={inTransitCount} color="#2563eb" />
        <StatCard label="Order Value Lost" value={inr(valueLost)} color="#dc2f4a" />
      </div>
      {otherCount > 0 && (
        <div style={{ marginBottom: "18px" }}>
          <Note kind="warn">{otherCount} RTO order{otherCount !== 1 ? "s" : ""} in this set have a local status this tab doesn&apos;t recognize (not &quot;rto&quot; — often means the local Shipment sync hasn&apos;t caught up yet). Still counted in Total RTO, just not in the two buckets above — run Sync Shimozo on the Shipments tab to resolve.</Note>
        </div>
      )}
      {listErr && <div style={{ marginBottom: "18px" }}><Note kind="err">{listErr}</Note></div>}

      <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", overflow: "hidden", marginBottom: "18px" }}>
        <div style={{ padding: "14px 18px", borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between" }}>
          <span style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>RTO orders in range</span>
          <span style={{ fontSize: "12px", color: C.faint }}>{returns.length} shown</span>
        </div>
        {listLoading ? (
          <div style={{ padding: "32px", textAlign: "center", color: C.faint }}>Loading…</div>
        ) : returns.length === 0 ? (
          <div style={{ padding: "32px", textAlign: "center", color: C.faint }}>No RTO orders in this range.</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                  {["Order", "Customer", "Origin Status", "Reason", "Request", "AWB", "Courier", "Order Value", "RTO Date"].map((h) => (
                    <th key={h} style={{ padding: "10px 12px", textAlign: "left", color: C.faint, fontWeight: 600, whiteSpace: "nowrap" }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {returns.map((row) => {
                  const origin = originStatus(row);
                  return (
                    <tr key={row.trackingId} style={{ borderBottom: `1px solid ${C.border}` }}>
                      <td style={{ padding: "11px 12px", color: C.ink, fontWeight: 600 }}>{row.order ?? "—"}</td>
                      <td style={{ padding: "11px 12px", color: C.dim }}>{row.customerName ?? "—"}</td>
                      <td style={{ padding: "11px 12px", color: origin.color, fontWeight: 600 }}>{origin.label}</td>
                      <td style={{ padding: "11px 12px", color: C.dim }}>
                        {row.returnReasonId != null ? (
                          reasonTitle[row.returnReasonId] ?? `#${row.returnReasonId}`
                        ) : (
                          <RtoReasonCell tracking={row.awb ? tracking[row.awb] : undefined} loading={trackingLoading} />
                        )}
                      </td>
                      <td style={{ padding: "11px 12px", color: C.dim }}>{row.customerRequest ?? "—"}</td>
                      <td style={{ padding: "11px 12px", color: C.dim, fontFamily: "monospace", fontSize: "11px" }}>{row.awb ?? "—"}</td>
                      <td style={{ padding: "11px 12px", color: C.dim }}>{row.courier ?? "—"}</td>
                      <td style={{ padding: "11px 12px", color: "#dc2f4a" }}>{inr(row.orderValue)}</td>
                      <td style={{ padding: "11px 12px", color: C.faint, fontSize: "11px" }}>{row.eventDate}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink, marginBottom: "10px" }}>Log a New Return</div>
      <Card title="Return Order">
        <div className="grid-stack-mobile" style={grid}>
          <Field label="Order ID *" value={f.order_id} onChange={(e) => set("order_id", e.target.value)} />
          <Field label="Order Date *" type="date" value={f.order_date} onChange={(e) => set("order_date", e.target.value)} />
          <label style={{ display: "block" }}>
            <span style={{ fontSize: "11px", color: C.faint, fontWeight: 600, display: "block", marginBottom: "4px" }}>Return reason *</span>
            <select value={f.return_reason_id} onChange={(e) => set("return_reason_id", e.target.value)} style={inputStyle}>
              <option value="">Select…</option>
              {reasons.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
            </select>
          </label>
        </div>
      </Card>
      <Card title="Pickup (from customer)">
        <div className="grid-stack-mobile" style={grid}>
          <Field label="Name *" value={f.pickup_name} onChange={(e) => set("pickup_name", e.target.value)} />
          <Field label="Phone *" value={f.pickup_phone} onChange={(e) => set("pickup_phone", e.target.value)} />
          <Field label="Pincode *" value={f.pickup_pin_code} onChange={(e) => set("pickup_pin_code", e.target.value)} />
          <Field label="Address line 1 *" value={f.pickup_address_line_one} onChange={(e) => set("pickup_address_line_one", e.target.value)} />
          <Field label="Address line 2" value={f.pickup_address_line_two} onChange={(e) => set("pickup_address_line_two", e.target.value)} />
          <Field label="City *" value={f.pickup_city} onChange={(e) => set("pickup_city", e.target.value)} />
          <Field label="State *" value={f.pickup_state} onChange={(e) => set("pickup_state", e.target.value)} />
        </div>
      </Card>
      <Card title="Product & Package">
        <div className="grid-stack-mobile" style={grid}>
          <Field label="Product name *" value={f.product_name} onChange={(e) => set("product_name", e.target.value)} />
          <Field label="Quantity *" value={f.product_qty} onChange={(e) => set("product_qty", e.target.value)} />
          <Field label="Unit price *" value={f.unit_price} onChange={(e) => set("unit_price", e.target.value)} />
          <Field label="Weight (kg) *" value={f.weight} onChange={(e) => set("weight", e.target.value)} />
          <Field label="Length (cm) *" value={f.length} onChange={(e) => set("length", e.target.value)} />
          <Field label="Width (cm) *" value={f.width} onChange={(e) => set("width", e.target.value)} />
          <Field label="Height (cm) *" value={f.height} onChange={(e) => set("height", e.target.value)} />
          <Field label="Customer request *" value={f.customer_request} onChange={(e) => set("customer_request", e.target.value)} placeholder="REFUND" />
          <Field label="Comment" value={f.reason_comment} onChange={(e) => set("reason_comment", e.target.value)} />
        </div>
        <div style={{ marginTop: "14px" }}>
          <button onClick={submit} disabled={busy || !f.order_id || !f.return_reason_id} style={btn(!busy && !!f.order_id && !!f.return_reason_id)}>{busy ? "Pushing…" : "Push Return Order"}</button>
        </div>
        {msg && <Note kind={msg.kind}>{msg.text}</Note>}
      </Card>
    </>
  );
}

/* ─────────────────────────── COD Remittance ─────────────────────────── */

interface RemittanceBatch {
  id: number;
  generated_date: string;
  generated_cod: string;
  net_payable_cod_amount: string;
  paid_cod: number;
  orders_count: number;
  payment_status: string;
  payment_date: string;
  bank_transaction_reference: string | null;
  total_ecod_charge: string;
}

interface CodBalance {
  totalGenerated: number;
  totalPaid: number;
  totalDue: number;
  nextRemittanceAmount: number;
  nextRemittanceDate: string;
}

// Shipmozo's v1 /get-cod-remittance has no confirmed date-filter param (live
// probe 2026-08-19: total_pages=1 for the whole account history — it just
// returns everything, unlike the webparex panel list endpoints), so the
// shared module date range is applied client-side against generated_date
// instead of a server query param — same "fetch once, filter locally"
// pattern the P&L page already uses for its own date range.
function parseRemittanceDate(raw: string): string {
  // "18 Aug 2026" -> "2026-08-19"
  const MONTHS: Record<string, string> = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };
  const m = raw.match(/^(\d{1,2})\s+(\w{3})\s+(\d{4})$/);
  if (!m) return "";
  const [, day, mon, year] = m;
  const mm = MONTHS[mon];
  if (!mm) return "";
  return `${year}-${mm}-${day.padStart(2, "0")}`;
}

function CodRemittanceTab({ dateFrom, dateTo }: { dateFrom: string; dateTo: string }) {
  const [batches, setBatches] = useState<RemittanceBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [balance, setBalance] = useState<CodBalance | null>(null);
  const [balanceErr, setBalanceErr] = useState("");
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setErr(""); setBalanceErr("");
    const r = await fetch("/api/shipmozo/cod-remittance");
    const d = await r.json();
    if (d.error) setErr(d.error);
    else setBatches(d.batches ?? []);
    setBalance(d.balance ?? null);
    if (d.balanceError) setBalanceErr(d.balanceError);
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  // Balance figures (next remittance due, total due) are absolute
  // running-account state, not historical — deliberately NOT date-filtered.
  // Only the batch list itself, and stats derived from it, reflect the
  // shared range.
  const filteredBatches = useMemo(() => {
    if (!dateFrom || !dateTo) return batches;
    return batches.filter((b) => {
      const d = parseRemittanceDate(b.generated_date);
      return d && d >= dateFrom && d <= dateTo;
    });
  }, [batches, dateFrom, dateTo]);

  const pendingAmt = filteredBatches.filter(b => b.payment_status === "PENDING").reduce((s, b) => s + parseFloat(b.net_payable_cod_amount || "0"), 0);
  const paidAmt = filteredBatches.filter(b => b.payment_status !== "PENDING").reduce((s, b) => s + parseFloat(b.net_payable_cod_amount || "0"), 0);

  return (
    <>
      <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "10px", marginBottom: "10px" }}>
        <StatCard label="Total Batches" value={filteredBatches.length} color="#4a54e1" />
        <StatCard label="Pending" value={inr(pendingAmt)} color="#b45309" sub={`${filteredBatches.filter(b => b.payment_status === "PENDING").length} batches`} />
        <StatCard label="Paid" value={inr(paidAmt)} color="#0f9960" sub={`${filteredBatches.filter(b => b.payment_status !== "PENDING").length} batches`} />
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
          <button onClick={load} disabled={loading} style={btn(!loading)}>{loading ? "Loading…" : "Refresh"}</button>
        </div>
      </div>

      <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "10px", marginBottom: "18px" }}>
        <StatCard
          label="Next Remittance"
          value={balance ? inr(balance.nextRemittanceAmount) : "—"}
          color="#2563eb"
          sub={balance ? balance.nextRemittanceDate : undefined}
        />
        <StatCard
          label="Total Remittance Due"
          value={balance ? inr(balance.totalDue) : "—"}
          color="#dc2f4a"
        />
      </div>

      {balanceErr && <Note kind="err">Balance summary unavailable: {balanceErr}</Note>}
      {err && <Note kind="err">{err}</Note>}

      <div style={{ background: "#f1eeff", border: `1px solid #d6dbe6`, borderRadius: "8px", padding: "10px 14px", marginBottom: "14px", fontSize: "12px", color: "#7c3aed" }}>
        NDR (Non-Delivery Report) actions are not available via Shipmozo API — manage them directly in the Shipmozo panel.
      </div>

      <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", overflow: "hidden" }}>
        <div style={{ padding: "14px 18px", borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between" }}>
          <span style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>COD Remittance Batches</span>
          <span style={{ fontSize: "12px", color: C.faint }}>{filteredBatches.length} batches</span>
        </div>
        {loading ? (
          <div style={{ padding: "32px", textAlign: "center", color: C.faint }}>Loading…</div>
        ) : filteredBatches.length === 0 ? (
          <div style={{ padding: "32px", textAlign: "center", color: C.faint }}>No COD remittance batches in this date range.</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                  {["Batch ID", "Generated", "Orders", "COD Collected", "eCOD Charge", "Net Payable", "Status", "Payment Date", "Bank Ref"].map(h => (
                    <th key={h} style={{ padding: "10px 12px", textAlign: "left", color: C.faint, fontWeight: 600, whiteSpace: "nowrap" }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredBatches.map(b => {
                  const isPending = b.payment_status === "PENDING";
                  return (
                    <tr key={b.id} style={{ borderBottom: `1px solid ${C.border}` }}>
                      <td style={{ padding: "11px 12px", color: C.accent, fontFamily: "monospace" }}>{b.id}</td>
                      <td style={{ padding: "11px 12px", color: C.dim }}>{b.generated_date}</td>
                      <td style={{ padding: "11px 12px", color: C.ink, textAlign: "center" }}>{b.orders_count}</td>
                      <td style={{ padding: "11px 12px", color: C.ink }}>{inr(parseFloat(b.generated_cod || "0"))}</td>
                      <td style={{ padding: "11px 12px", color: C.dim }}>{inr(parseFloat(b.total_ecod_charge || "0"))}</td>
                      <td style={{ padding: "11px 12px", color: C.ink, fontWeight: 700 }}>{inr(parseFloat(b.net_payable_cod_amount || "0"))}</td>
                      <td style={{ padding: "11px 12px" }}>
                        <span style={{
                          fontSize: "10px", fontWeight: 600, padding: "2px 8px", borderRadius: "10px",
                          background: isPending ? "rgba(245,158,11,0.15)" : "rgba(15, 153, 96,0.15)",
                          color: isPending ? "#b45309" : "#0f9960",
                        }}>{b.payment_status}</span>
                      </td>
                      <td style={{ padding: "11px 12px", color: C.dim }}>{b.payment_date === "--" ? "—" : b.payment_date}</td>
                      <td style={{ padding: "11px 12px", color: C.faint, fontFamily: "monospace", fontSize: "10px" }}>{b.bank_transaction_reference ?? "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

/* ─────────────────────────── NDR ─────────────────────────── */

interface NdrOrder {
  id: string;
  order: string | null;
  customer: string | null;
  shipmozoId: string | null;
  awb: string | null;
  courier: string | null;
  type: string | null;
  status: string | null;
  cost: number | null;
  estDelivery: string | null;
  synced: string | null;
  ticketId: string | null;
  tags: string[];
  customerPhone: string | null;
  orderCreatedAt: string | null;
  lineItems: { title: string; quantity: number }[] | null;
  ndrCallOutcome: string | null;
  ndrCallAt: string | null;
  aiCall: NdrAiCallInfo | null;
}

// Latest AI re-delivery call for an NDR order (NdrAiCall row — see
// lib/voiceAgent/ndrCalling.ts). Zyvor-only.
interface NdrAiCallInfo {
  status: string; // CALLING | DONE | FAILED
  outcome: string | null; // reattempt | refused | unclear | wrong_person | not_reachable
  attempts: number;
  lastCalledAt: string | null;
  summary: string | null;
  preferredDate: string | null;
  preferredTime: string | null;
  addressNote: string | null;
  alternatePhone: string | null;
  ticketAction: string | null;
  deliveryAddress: string | null;
  addressStatus: string | null; // confirmed | corrected (address-problem calls)
  correctedAddress: string | null;
}

// How many NDR AI calls "AI Call All" keeps running at once (the voice agent
// also caps this server-side via MAX_CONCURRENT_CALLS). Lowered 5 -> 2 on
// 2026-09-25: the OpenAI realtime limit (40k tokens/min for the org) refused
// replies during 5-at-once bursts. Raise both together after a tier upgrade.
// 2 -> 1 the same day: real calls #3453/#3457 overlapped and #3457 still got
// two rate-limit refusals in a row (6.2s + 3.8s waits) at 2 at once.
const NDR_CALL_ALL_CONCURRENCY = 1;

const NDR_AI_OUTCOME_LABEL: Record<string, { label: string; color: string }> = {
  reattempt: { label: "Re-delivery agreed", color: "#0f9960" },
  refused: { label: "Customer refused", color: "#dc2f4a" },
  unclear: { label: "No decision", color: "#b45309" },
  wrong_person: { label: "Wrong person", color: "#b45309" },
  not_reachable: { label: "Not answered", color: "#b45309" },
};

// A "reattempt" whose day/time failed the transcript check posts nothing to
// the courier (lib/voiceAgent/ndrCalling.ts), so it must not show green.
function ndrOutcomeInfo(outcome: string | null | undefined, ticketAction: string | null | undefined) {
  if (!outcome) return undefined;
  if (outcome === "reattempt" && ticketAction?.replace(/^DRY RUN — /, "").startsWith("Nothing posted")) {
    return { label: "Agreed — confirm day/time", color: "#b45309" };
  }
  return NDR_AI_OUTCOME_LABEL[outcome];
}

// Filter key for the NDR "AI call result" dropdown. Same states the
// NdrAiCallCell shows, plus "none" for orders never called.
const NDR_RESULT_FILTERS: { key: string; label: string }[] = [
  { key: "none", label: "Not called yet" },
  { key: "unclear", label: "No decision" },
  { key: "not_reachable", label: "Not answered" },
  { key: "reattempt", label: "Re-delivery agreed" },
  { key: "reattempt_check", label: "Agreed — confirm day/time" },
  { key: "refused", label: "Customer refused" },
  { key: "wrong_person", label: "Wrong person" },
  { key: "failed", label: "Call failed" },
  { key: "calling", label: "On call now" },
];

function ndrResultKey(ai: NdrAiCallInfo | null): string {
  if (!ai) return "none";
  if (ai.status === "CALLING") return "calling";
  if (ai.status === "FAILED") return "failed";
  if (ai.outcome === "reattempt" && ndrOutcomeInfo(ai.outcome, ai.ticketAction)?.label !== NDR_AI_OUTCOME_LABEL.reattempt.label) return "reattempt_check";
  return ai.outcome ?? "none";
}

function formatNdrSlot(ai: NdrAiCallInfo): string {
  let date = "";
  if (ai.preferredDate) {
    const [y, m, d] = ai.preferredDate.split("-").map(Number);
    date = new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
  }
  return [date, ai.preferredTime].filter(Boolean).join(", ");
}

// NDR Actions → AI re-delivery call: the button plus the latest call's
// result (agreed slot, what was posted on the ticket); full summary on hover.
function NdrAiCallCell({ ai, busy, disabled, onCall }: { ai: NdrAiCallInfo | null; busy: boolean; disabled: boolean; onCall: () => void }) {
  const calling = ai?.status === "CALLING";
  const info = ndrOutcomeInfo(ai?.outcome, ai?.ticketAction);
  const slot = ai ? formatNdrSlot(ai) : "";
  const tooltip = ai
    ? [
        ai.summary,
        ai.addressStatus === "corrected" && ai.correctedAddress ? `New address: ${ai.correctedAddress}` : null,
        ai.addressStatus === "confirmed" && ai.deliveryAddress ? `Address confirmed: ${ai.deliveryAddress}` : null,
        ai.deliveryAddress && !ai.addressStatus && ai.status === "DONE" ? `Address not confirmed on call (on file: ${ai.deliveryAddress})` : null,
        ai.addressNote ? `Address note: ${ai.addressNote}` : null,
        ai.alternatePhone ? `Alternate number: ${ai.alternatePhone}` : null,
        ai.ticketAction ? `Ticket: ${ai.ticketAction}` : null,
        ai.lastCalledAt ? `Last call: ${new Date(ai.lastCalledAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} · ${ai.attempts} call(s)` : null,
      ].filter(Boolean).join("\n")
    : "";
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
      <button
        onClick={onCall}
        disabled={busy || calling || disabled}
        title="Call the customer with the AI agent to arrange a re-delivery, then post the agreed slot on the reattempt ticket"
        style={{ ...menuItem, width: "auto", display: "inline-block", border: `1px solid ${C.border}`, borderRadius: "6px", padding: "4px 10px", color: busy || calling || disabled ? C.faint : "#0f766e", cursor: busy || calling || disabled ? "not-allowed" : "pointer" }}
      >
        {busy ? "Placing…" : <><PhoneIcon size={12} />{calling ? "On call…" : ai ? "Call again" : "AI Call"}</>}
      </button>
      {ai && !calling && (
        <div title={tooltip} style={{ fontSize: "10px", lineHeight: 1.35, maxWidth: "190px", cursor: tooltip ? "help" : "default" }}>
          {ai.status === "FAILED" ? (
            <span style={{ color: "#dc2f4a", fontWeight: 600 }}>Call failed</span>
          ) : info ? (
            <span style={{ color: info.color, fontWeight: 700 }}>{info.label}{slot ? ` · ${slot}` : ""}</span>
          ) : null}
          {ai.addressStatus && (
            <div style={{ color: ai.addressStatus === "corrected" ? "#b45309" : "#0f9960", fontWeight: 600 }}>
              {ai.addressStatus === "corrected" ? "New address given" : "Address confirmed"}
            </div>
          )}
          {ai.ticketAction && <div style={{ color: C.faint }}>{ai.ticketAction}</div>}
        </div>
      )}
    </div>
  );
}

interface NdrCallTranscript {
  at: string;
  outcome: string | null;
  summary: string | null;
  note: string | null;
  ticketAction: string | null;
  turns: { role: string; text: string }[];
}

// Popup with the transcripts of an order's AI re-delivery calls, newest
// first (NDR Actions → "Call transcript").
function NdrTranscriptModal({ orderName, onClose }: { orderName: string; onClose: () => void }) {
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [calls, setCalls] = useState<NdrCallTranscript[]>([]);
  useEffect(() => {
    fetch(`/api/shipmozo/ndr/ai-call/transcript?order=${encodeURIComponent(orderName)}`)
      .then((r) => r.json())
      .then((d) => { if (d.ok) setCalls(d.calls ?? []); else setErr(d.error ?? "Failed to load transcript"); })
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [orderName]);

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, padding: "20px" }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "12px", padding: "20px 24px", width: "520px", maxWidth: "95vw", maxHeight: "80vh", display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
          <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>AI Call Transcript — {orderName}</div>
          <button onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", fontSize: "16px", color: C.faint }}>×</button>
        </div>
        <div style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: "18px" }}>
          {loading && <div style={{ fontSize: "12px", color: C.faint }}>Loading…</div>}
          {err && <div style={{ fontSize: "12px", color: "#dc2f4a" }}>{err}</div>}
          {!loading && !err && calls.length === 0 && <div style={{ fontSize: "12px", color: C.faint }}>No finished AI call for this order yet.</div>}
          {calls.map((c, ci) => {
            const info = ndrOutcomeInfo(c.outcome, c.ticketAction);
            return (
              <div key={ci} style={{ borderTop: ci > 0 ? `1px solid ${C.border}` : "none", paddingTop: ci > 0 ? "14px" : 0 }}>
                <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap", marginBottom: "6px" }}>
                  <span style={{ fontSize: "11px", color: C.faint }}>{new Date(c.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</span>
                  {info && <span style={{ fontSize: "10px", fontWeight: 700, padding: "2px 8px", borderRadius: "10px", background: `${info.color}22`, color: info.color }}>{info.label}</span>}
                </div>
                {c.summary && <div style={{ fontSize: "11px", color: C.dim, marginBottom: "4px" }}>{c.summary}</div>}
                {c.ticketAction && <div style={{ fontSize: "10px", color: C.faint, marginBottom: "8px", whiteSpace: "pre-wrap" }}>Ticket: {c.ticketAction}</div>}
                {c.turns.length === 0 ? (
                  <div style={{ fontSize: "11px", color: C.faint }}>{c.outcome === "not_reachable" ? "Call not answered — no conversation." : "No transcript recorded."}</div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                    {c.turns.map((t, ti) => {
                      const agent = t.role === "agent";
                      return (
                        <div key={ti} style={{ alignSelf: agent ? "flex-end" : "flex-start", maxWidth: "85%" }}>
                          <div style={{ background: agent ? "rgba(74, 84, 225,0.12)" : "rgba(136,136,170,0.12)", border: `1px solid ${agent ? "#4f46e544" : C.border}`, borderRadius: "10px", padding: "7px 10px" }}>
                            <div style={{ fontSize: "12px", color: C.ink, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{t.text}</div>
                          </div>
                          <div style={{ fontSize: "10px", color: C.faint, marginTop: "2px", textAlign: agent ? "right" : "left" }}>{agent ? "Simran (AI)" : "Customer"}</div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

interface NdrTrackingScan {
  date: string | null;
  time: string | null;
  location: string | null;
  status: string | null;
}

interface NdrTracking {
  ok: boolean;
  awb: string;
  currentStatus: string | null;
  expectedDeliveryDate: string | null;
  attempted: boolean;
  refused: boolean;
  refusalReason: string | null;
  latestScan: NdrTrackingScan | null;
  timeline: NdrTrackingScan[];
  error?: string;
}

// NDR Call outcome — team's own internal log ("did we call about this NDR"),
// separate from the tracking-derived `refused` flag below. If tracking shows
// a courier-confirmed refusal, that visually overrides this button with a
// "Cancelled" badge (calling is moot) even if no call was ever logged.
const NDR_CALL_OUTCOMES: { value: string; label: string; color: string }[] = [
  { value: "CALL_CONFIRMED", label: "Call Confirmed", color: "#0f9960" },
  { value: "REFUSED_ON_CALL", label: "Refused on Call", color: "#dc2f4a" },
  { value: "NOT_REACHABLE", label: "Not Reachable", color: "#b45309" },
];

function NdrCallButton({ orderName, initialOutcome, refused }: { orderName: string | null; initialOutcome: string | null; refused: boolean }) {
  const [outcome, setOutcome] = useState(initialOutcome);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => { setOutcome(initialOutcome); }, [initialOutcome]);

  // Courier already confirmed the customer refused delivery at the door —
  // this is derived from tracking scans at render time, never logged as a
  // fake call row. Takes visual priority over an unset/manual call outcome.
  if (refused) {
    return (
      <span
        title="Courier tracking shows a confirmed refusal — calling isn't needed."
        style={{ display: "inline-block", marginTop: "4px", fontSize: "10px", fontWeight: 700, padding: "3px 9px", borderRadius: "6px", background: "rgba(85,85,119,0.25)", color: "#dc2f4a", border: "1px solid #dc262655" }}
      >
        Cancelled
      </span>
    );
  }

  const save = async (val: string) => {
    if (!orderName) return;
    setSaving(true); setOpen(false);
    try {
      const r = await fetch("/api/shipmozo/ndr/call", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderId: orderName, outcome: val }) });
      const d = await r.json();
      if (d.ok) setOutcome(val);
    } catch { /* leave outcome unchanged — button stays clickable to retry */ }
    setSaving(false);
  };

  const info = NDR_CALL_OUTCOMES.find((o) => o.value === outcome);
  const color = info?.color ?? C.faint;
  const bg = info ? `${info.color}22` : "transparent";

  return (
    <div style={{ position: "relative", marginTop: "4px" }}>
      <button
        onClick={() => orderName && !saving && setOpen((v) => !v)}
        disabled={saving || !orderName}
        style={{ background: bg, color, border: `1px solid ${info ? `${info.color}44` : C.border}`, borderRadius: "6px", padding: "3px 8px", fontSize: "10px", fontWeight: 600, cursor: !orderName ? "not-allowed" : saving ? "wait" : "pointer", whiteSpace: "nowrap" }}
      >
        {saving ? "Saving…" : (info?.label ?? "NDR Call ▾")}
      </button>
      {open && (
        <div
          style={{ position: "absolute", left: 0, top: "100%", zIndex: 20, background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "8px", minWidth: "140px", boxShadow: "0 8px 24px rgba(16, 24, 40, 0.12)", overflow: "hidden" }}
          onMouseLeave={() => setOpen(false)}
        >
          {NDR_CALL_OUTCOMES.map((o) => (
            <button key={o.value} onClick={() => save(o.value)} style={{ ...menuItem, color: o.color }}>
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Shared hover-timeline popover — wraps any trigger content, shows the full
// recent tracking-scan history (most recent first) on hover. Extracted so
// NDR Comments and the RTO tab's Reason cell (RtoReasonCell below) share the
// exact same hover behavior/markup instead of two copies drifting apart.
function TrackingTimelineHover({ timeline, children }: { timeline: NdrTrackingScan[]; children: React.ReactNode }) {
  const [hover, setHover] = useState(false);
  return (
    <div style={{ position: "relative", display: "inline-block" }} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onClick={(e) => { e.stopPropagation(); setHover((h) => !h); }}>
      <div style={{ cursor: timeline.length > 0 ? "help" : "default" }}>{children}</div>
      {hover && timeline.length > 0 && (
        <div style={{ position: "absolute", left: 0, top: "100%", marginTop: "4px", zIndex: 30, background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "8px", padding: "10px 12px", minWidth: "240px", maxWidth: "320px", boxShadow: "0 8px 24px rgba(16, 24, 40, 0.12)", pointerEvents: "none" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: "7px" }}>
            {timeline.map((s, i) => (
              <div key={i}>
                <div style={{ fontSize: "11px", color: C.ink, fontWeight: 600 }}>{s.status ?? "—"}</div>
                <div style={{ fontSize: "10px", color: C.faint }}>{[s.date, s.time].filter(Boolean).join(" ")}{s.location ? ` · ${s.location}` : ""}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// NDR Comments cell — compact "attempted?" + latest courier scan, full recent
// timeline on hover (via TrackingTimelineHover), plus the NDR Call button below.
function NdrCommentsCell({ tracking, loading, orderName, ndrCallOutcome }: {
  tracking: NdrTracking | undefined; loading: boolean; orderName: string | null; ndrCallOutcome: string | null;
}) {
  let trackingBody: React.ReactNode;
  if (!tracking) {
    trackingBody = <span style={{ fontSize: "11px", color: C.faint }}>{loading ? "Loading…" : "—"}</span>;
  } else if (!tracking.ok) {
    trackingBody = <span style={{ fontSize: "11px", color: C.faint }}>tracking unavailable</span>;
  } else if (!tracking.latestScan) {
    trackingBody = <span style={{ fontSize: "11px", color: C.faint }}>No scans yet</span>;
  } else {
    const latest = tracking.latestScan;
    trackingBody = (
      <TrackingTimelineHover timeline={tracking.timeline}>
        <div style={{ fontSize: "10px", fontWeight: 700, color: tracking.attempted ? "#b45309" : C.dim }}>
          {tracking.attempted ? "Attempted" : "Not attempted"}
        </div>
        <div style={{ fontSize: "11px", color: C.ink, maxWidth: "150px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {truncateComment(latest.status ?? "—", 28)}
        </div>
        {latest.date && <div style={{ fontSize: "10px", color: C.faint }}>{latest.date}{latest.time ? ` ${latest.time}` : ""}</div>}
      </TrackingTimelineHover>
    );
  }

  return (
    <div>
      {trackingBody}
      <NdrCallButton orderName={orderName} initialOutcome={ndrCallOutcome} refused={tracking?.ok ? tracking.refused : false} />
    </div>
  );
}

// RTO tab's Reason cell — same tracking data + refusal-phrase matching as
// NDR (REFUSAL_PHRASES / matchRefusalPhrase in app/api/shipmozo/ndr.ts,
// fetched here via the same /api/shipmozo/ndr/track endpoint), reusing
// TrackingTimelineHover for the hover-timeline so it behaves identically to
// NDR Comments. The passbook (this tab's RTO set) carries no reason at all —
// this is enrichment derived entirely from the courier's own tracking scans.
function RtoReasonCell({ tracking, loading }: { tracking: NdrTracking | undefined; loading: boolean }) {
  if (!tracking) return <span style={{ fontSize: "11px", color: C.faint }}>{loading ? "Loading…" : "—"}</span>;
  if (!tracking.ok) return <span style={{ fontSize: "11px", color: C.faint }}>tracking unavailable</span>;
  const reason = tracking.refusalReason;
  return (
    <TrackingTimelineHover timeline={tracking.timeline}>
      <span style={{ fontSize: "11px", fontWeight: reason ? 600 : 400, color: reason ? "#dc2f4a" : "#b45309" }}>
        {reason ?? "Check"}
      </span>
    </TrackingTimelineHover>
  );
}

interface NdrTicketMessage {
  sender: string | null;
  text: string | null;
  createdAt: string | null;
}

interface NdrTicketConversation {
  ok: boolean;
  ticketId: string | null;
  category: string | null;
  status: string | null;
  createdAt: string | null;
  lastUpdated: string | null;
  messages: NdrTicketMessage[];
  error?: string;
}

// Mirrors AiTicketDraftRow (app/api/shipmozo/ai-ticket-draft.ts).
interface AiTicketDraft {
  id: number;
  draftText: string | null;
  needsInput: boolean;
  needsInputNote: string | null;
  errorMessage: string | null;
}

// Cheap client-side mirror of ai-ticket-draft.ts's "flag risky replies"
// intent — just an extra visual nudge before Send, not a hard gate. Real
// safety comes from the human review step itself.
const RISKY_REPLY_RE = /\bRTO\b|authoriz|reattempt|cancel/i;

// Reattempt ticket conversation modal — mirrors the panel's Support
// Conversations chat. Loads the thread and lets the team post a new comment
// onto the real, live ticket (POST /customer/ticket/update). Also surfaces
// an AI-drafted suggestion (draft-and-approve only — see ai-ticket-draft.ts);
// nothing from the AI ever posts without the user's explicit Send click.
function TicketChatModal({ ticketId, orderLabel, onClose, title = "Reattempt Ticket" }: { ticketId: string; orderLabel: string | null; onClose: () => void; title?: string }) {
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [conv, setConv] = useState<NdrTicketConversation | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState("");
  const [justSent, setJustSent] = useState(false);

  const [activeDraft, setActiveDraft] = useState<AiTicketDraft | null>(null);
  const [pristineText, setPristineText] = useState<string | null>(null); // draftText at generation time — diverging from this means "edited"
  const [aiLoading, setAiLoading] = useState(false);
  const [aiErr, setAiErr] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setErr("");
    try {
      const r = await fetch(`/api/shipmozo/ndr/ticket?id=${encodeURIComponent(ticketId)}`);
      const d = await r.json();
      if (!d.ok) { setErr(d.error ?? "Failed to load ticket"); setLoading(false); return; }
      setConv(d);
      const lastCourierMsg = [...(d.messages as NdrTicketMessage[])].reverse().find((m) => (m.sender ?? "").toUpperCase() !== "USER");
      const qs = new URLSearchParams({ ticketId });
      if (lastCourierMsg?.text) qs.set("lastComment", lastCourierMsg.text);
      const dr = await fetch(`/api/shipmozo/ndr/ticket/draft?${qs.toString()}`).then((res) => res.json()).catch(() => null);
      if (dr?.ok && dr.draft) {
        setActiveDraft(dr.draft);
        setPristineText(dr.draft.draftText);
        if (dr.draft.draftText) setDraft(dr.draft.draftText);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load ticket");
    }
    setLoading(false);
  }, [ticketId]);
  useEffect(() => { load(); }, [load]);

  const statusOpen = conv?.status?.toLowerCase() === "open";
  const lastCourierMessage = conv ? [...conv.messages].reverse().find((m) => (m.sender ?? "").toUpperCase() !== "USER") : undefined;
  const draftIsEdited = activeDraft && !activeDraft.needsInput && pristineText != null && draft.trim() !== pristineText.trim();

  const generateDraft = async () => {
    if (!orderLabel || aiLoading) return;
    setAiLoading(true); setAiErr("");
    try {
      const r = await fetch("/api/shipmozo/ndr/ticket/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticketId, orderName: orderLabel }),
      });
      const d = await r.json();
      if (!d.ok) { setAiErr(d.error ?? "Failed to generate draft"); setAiLoading(false); return; }
      const drow = d.draft as AiTicketDraft;
      if (drow.errorMessage) {
        setAiErr(drow.errorMessage);
      } else {
        setActiveDraft(drow);
        setPristineText(drow.draftText);
        if (drow.draftText) setDraft(drow.draftText);
      }
    } catch (e) {
      setAiErr(e instanceof Error ? e.message : "Failed to generate draft");
    }
    setAiLoading(false);
  };

  const discardDraft = async () => {
    if (!activeDraft) return;
    const id = activeDraft.id;
    setActiveDraft(null); setPristineText(null); setDraft(""); setAiErr("");
    try {
      await fetch("/api/shipmozo/ndr/ticket/draft/reject", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ draftId: id }),
      });
    } catch { /* local state already cleared; best-effort */ }
  };

  const send = async () => {
    const comment = draft.trim();
    if (!comment || sending) return; // guard: no blank comments, no double-post
    setSending(true); setSendErr(""); setJustSent(false);
    try {
      const r = await fetch("/api/shipmozo/ndr/ticket/comment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticketId, comment, draftId: activeDraft && !activeDraft.needsInput ? activeDraft.id : null }),
      });
      const d = await r.json();
      if (!d.ok) {
        setSendErr(d.error ?? "Failed to send comment"); // keep draft — don't lose the text
      } else {
        setDraft("");
        setActiveDraft(null);
        setPristineText(null);
        setJustSent(true);
        await load(); // mirrors the panel's own flow: post, then reload details
        setTimeout(() => setJustSent(false), 2000);
      }
    } catch (e) {
      setSendErr(e instanceof Error ? e.message : "Failed to send comment");
    }
    setSending(false);
  };

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, padding: "20px" }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "12px", padding: "20px 24px", width: "440px", maxWidth: "95vw", maxHeight: "80vh", display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
          <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>{title} — {orderLabel ?? ticketId}</div>
          <button onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", fontSize: "16px", color: C.faint }}>×</button>
        </div>

        {conv && (
          <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "12px" }}>
            {conv.ticketId && <span style={{ fontSize: "11px", color: C.faint, fontFamily: "monospace" }}>{conv.ticketId}</span>}
            {conv.status && (
              <span style={{ fontSize: "10px", fontWeight: 600, padding: "2px 8px", borderRadius: "10px", background: statusOpen ? "rgba(15, 153, 96,0.15)" : "rgba(85,85,119,0.15)", color: statusOpen ? "#0f9960" : C.faint }}>
                {conv.status}
              </span>
            )}
          </div>
        )}

        <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: "10px", marginBottom: "12px", minHeight: "160px" }}>
          {loading ? (
            <div style={{ color: C.faint, fontSize: "12px", textAlign: "center", padding: "20px" }}>Loading conversation…</div>
          ) : err ? (
            <Note kind="err">{err}</Note>
          ) : conv && conv.messages.length > 0 ? (
            conv.messages.map((m, i) => {
              const mine = (m.sender ?? "").toUpperCase() === "USER";
              return (
                <div key={i} style={{ alignSelf: mine ? "flex-end" : "flex-start", maxWidth: "80%" }}>
                  <div style={{ background: mine ? "rgba(74, 84, 225,0.18)" : "rgba(136,136,170,0.12)", border: `1px solid ${mine ? "#4f46e544" : C.border}`, borderRadius: "10px", padding: "8px 10px" }}>
                    <div style={{ fontSize: "11px", color: C.ink, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{m.text}</div>
                  </div>
                  <div style={{ fontSize: "10px", color: C.faint, marginTop: "2px", textAlign: mine ? "right" : "left" }}>{mine ? "You" : "Shipmozo"} · {m.createdAt ?? ""}</div>
                </div>
              );
            })
          ) : (
            <div style={{ color: C.faint, fontSize: "12px", textAlign: "center", padding: "20px" }}>No messages yet.</div>
          )}
        </div>

        {(() => {
          const ticketClosed = Boolean(conv) && !statusOpen;
          const inputDisabled = sending || ticketClosed || !conv;
          const canSend = Boolean(conv) && statusOpen && !sending && draft.trim().length > 0;
          const canGenerate = !ticketClosed && Boolean(lastCourierMessage) && !aiLoading;
          const risky = draft.trim().length > 0 && RISKY_REPLY_RE.test(draft);
          return (
            <div>
              {!ticketClosed && lastCourierMessage && (
                <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "8px" }}>
                  <button onClick={generateDraft} disabled={!canGenerate} style={{ ...btn(canGenerate), padding: "5px 12px", fontSize: "11px", background: canGenerate ? "#4a54e1" : "#d6dbe6" }}>
                    {aiLoading ? "Drafting…" : activeDraft ? "✨ Regenerate AI Draft" : "✨ Generate AI Draft"}
                  </button>
                  {activeDraft && (
                    <button onClick={discardDraft} disabled={aiLoading} style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: "6px", padding: "5px 10px", fontSize: "11px", color: C.faint, cursor: "pointer" }}>
                      Discard
                    </button>
                  )}
                  {aiErr && <span style={{ fontSize: "10px", color: "#dc2f4a" }}>{aiErr}</span>}
                </div>
              )}

              {activeDraft?.needsInput && (
                <div style={{ background: "rgba(245,158,11,0.15)", border: "1px solid #b4530944", borderRadius: "6px", padding: "8px 10px", marginBottom: "8px" }}>
                  <div style={{ fontSize: "10px", fontWeight: 600, color: "#b45309", marginBottom: "2px" }}>AI needs your input</div>
                  <div style={{ fontSize: "11px", color: C.ink }}>{activeDraft.needsInputNote ?? "The AI couldn't draft a confident reply — write this one yourself."}</div>
                </div>
              )}
              {activeDraft && !activeDraft.needsInput && (
                <div style={{ fontSize: "10px", fontWeight: 600, color: "#4a54e1", marginBottom: "4px" }}>
                  ✨ AI draft{draftIsEdited ? " (edited)" : ""} — review before sending
                </div>
              )}

              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
                placeholder={ticketClosed ? "Ticket is closed — can't add a new comment." : "Add a comment for the courier…"}
                rows={3}
                disabled={inputDisabled}
                style={{ width: "100%", background: C.field, border: `1px solid ${activeDraft && !activeDraft.needsInput ? "#4f46e544" : C.fieldBorder}`, borderRadius: "6px", padding: "6px 8px", color: inputDisabled ? C.faint : C.ink, fontSize: "12px", outline: "none", resize: "none", fontFamily: "inherit", marginBottom: "4px" }}
              />
              {risky && (
                <div style={{ fontSize: "10px", color: "#dc2f4a", marginBottom: "4px" }}>
                  ⚠ This reply may authorize an action (RTO / cancel / reattempt) — double-check before sending.
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: "10px", color: sendErr ? "#dc2f4a" : justSent ? "#0f9960" : C.faint }}>
                  {sendErr ? sendErr : justSent ? "Sent ✓" : ticketClosed ? "Ticket is closed — can't send a new comment." : "Enter to send, Shift+Enter for a new line"}
                </span>
                <button onClick={send} disabled={!canSend} style={btn(canSend)}>{sending ? "Sending…" : "Send"}</button>
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
}

interface AiTicketRule {
  id: number;
  text: string;
  active: boolean;
}

interface AiApprovalStats {
  days: number;
  total: number;
  approved: number;
  edited: number;
  rejected: number;
  approvedPct: number | null;
}

// AI draft-reply agent settings: approval-rate quality signal (Part 4),
// standing rules fed into every draft prompt (Part 3), and the future
// auto-reply toggle — persisted but not read by any send path yet (see
// app/api/shipmozo/ndr/ai/settings/route.ts's comment; this build is
// draft-and-approve only, no auto-posting).
function AiRulesModal({ onClose }: { onClose: () => void }) {
  const [rules, setRules] = useState<AiTicketRule[]>([]);
  const [stats, setStats] = useState<AiApprovalStats | null>(null);
  const [newRuleText, setNewRuleText] = useState("");
  const [adding, setAdding] = useState(false);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(false);
  const [savingAutoReply, setSavingAutoReply] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setErr("");
    try {
      const [rulesRes, statsRes, settingsRes] = await Promise.all([
        fetch("/api/shipmozo/ndr/ai/rules").then((r) => r.json()),
        fetch("/api/shipmozo/ndr/ai/stats").then((r) => r.json()),
        fetch("/api/shipmozo/ndr/ai/settings").then((r) => r.json()),
      ]);
      if (rulesRes.ok) setRules(rulesRes.rules);
      if (statsRes.ok) setStats(statsRes.stats);
      if (settingsRes.ok) setAutoReplyEnabled(settingsRes.enabled);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load AI settings");
    }
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  const addRule = async () => {
    const text = newRuleText.trim();
    if (!text || adding) return;
    setAdding(true);
    try {
      const r = await fetch("/api/shipmozo/ndr/ai/rules", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }),
      });
      const d = await r.json();
      if (d.ok) { setRules((prev) => [...prev, d.rule]); setNewRuleText(""); }
    } catch { /* leave text, user can retry */ }
    setAdding(false);
  };

  const toggleRule = async (id: number, active: boolean) => {
    setRules((prev) => prev.map((r) => (r.id === id ? { ...r, active } : r))); // optimistic
    await fetch(`/api/shipmozo/ndr/ai/rules/${id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ active }),
    }).catch(() => {});
  };

  const deleteRule = async (id: number) => {
    setRules((prev) => prev.filter((r) => r.id !== id)); // optimistic
    await fetch(`/api/shipmozo/ndr/ai/rules/${id}`, { method: "DELETE" }).catch(() => {});
  };

  const saveAutoReply = async (enabled: boolean) => {
    setAutoReplyEnabled(enabled);
    setSavingAutoReply(true);
    await fetch("/api/shipmozo/ndr/ai/settings", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled, scope: [] }),
    }).catch(() => {});
    setSavingAutoReply(false);
  };

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, padding: "20px" }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "12px", padding: "20px 24px", width: "520px", maxWidth: "95vw", maxHeight: "82vh", display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
          <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}><BotIcon />AI Ticket-Reply Agent</div>
          <button onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", fontSize: "16px", color: C.faint }}>×</button>
        </div>

        {loading ? (
          <div style={{ color: C.faint, fontSize: "12px", textAlign: "center", padding: "20px" }}>Loading…</div>
        ) : err ? (
          <Note kind="err">{err}</Note>
        ) : (
          <div style={{ overflowY: "auto", flex: 1 }}>
            <div style={{ background: "#f1eeff", border: "1px solid #d6dbe6", borderRadius: "8px", padding: "10px 12px", marginBottom: "16px", fontSize: "11px", color: "#7c3aed" }}>
              {stats && stats.total > 0
                ? `Last ${stats.days} days: ${stats.total} drafts acted on — ${stats.approvedPct}% approved unchanged, ${stats.edited} edited, ${stats.rejected} rejected.`
                : `Last 30 days: no drafts acted on yet — approve/edit/reject a few tickets to start building this signal.`}
            </div>

            <div style={{ fontSize: "11px", fontWeight: 600, color: C.faint, marginBottom: "8px" }}>STANDING RULES</div>
            <div style={{ fontSize: "10px", color: C.faint, marginBottom: "10px" }}>
              Fed into every draft as the seller&apos;s own instructions — e.g. &quot;if address issue, ask for a corrected pincode&quot;.
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "6px", marginBottom: "12px" }}>
              {rules.length === 0 && <div style={{ fontSize: "11px", color: C.faint }}>No rules yet.</div>}
              {rules.map((r) => (
                <div key={r.id} style={{ display: "flex", alignItems: "flex-start", gap: "8px", padding: "6px 8px", background: C.field, borderRadius: "6px" }}>
                  <input type="checkbox" checked={r.active} onChange={(e) => toggleRule(r.id, e.target.checked)} style={{ marginTop: "3px" }} />
                  <span style={{ flex: 1, fontSize: "11px", color: r.active ? C.ink : C.faint, textDecoration: r.active ? "none" : "line-through" }}>{r.text}</span>
                  <button onClick={() => deleteRule(r.id)} style={{ background: "none", border: "none", cursor: "pointer", color: "#dc2f4a", fontSize: "13px" }}>×</button>
                </div>
              ))}
            </div>
            <div style={{ display: "flex", gap: "8px", marginBottom: "20px" }}>
              <input
                value={newRuleText}
                onChange={(e) => setNewRuleText(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") addRule(); }}
                placeholder="Add a rule…"
                style={{ flex: 1, background: C.field, border: `1px solid ${C.fieldBorder}`, borderRadius: "6px", padding: "6px 8px", fontSize: "12px", outline: "none" }}
              />
              <button onClick={addRule} disabled={adding || !newRuleText.trim()} style={btn(!adding && Boolean(newRuleText.trim()))}>Add</button>
            </div>

            <div style={{ fontSize: "11px", fontWeight: 600, color: C.faint, marginBottom: "8px" }}>AUTO-REPLY (FUTURE)</div>
            <div style={{ display: "flex", alignItems: "flex-start", gap: "8px" }}>
              <input type="checkbox" checked={autoReplyEnabled} disabled={savingAutoReply} onChange={(e) => saveAutoReply(e.target.checked)} style={{ marginTop: "3px" }} />
              <div style={{ fontSize: "11px", color: C.faint }}>
                Enable auto-reply once you trust the drafts. <strong style={{ color: "#b45309" }}>Not wired up yet in this build</strong> — no code path currently reads this setting, so nothing will auto-post even if you turn it on. This just saves your intent for when scoped auto-reply ships.
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─────────────────────── NDR Auto-Reply (classify + template reply) ───────────────────────
// Distinct from AiRulesModal above (that's the free-text thread-drafting
// agent). This is the deterministic classify-then-template system: every NDR
// ticket's live courier reason gets AI-classified into CUSTOMER_CANCELLED
// (flag, never reply) or a re-attempt category (send that category's fixed
// reply text). Rules table below is what's editable; see
// app/api/shipmozo/ndr-auto-reply.ts for the classifier + pass logic.

interface NdrReplyRule {
  id: number;
  category: string;
  label: string;
  description: string;
  replyText: string | null;
  active: boolean;
}

interface NdrAutoReplyLogEntry {
  id: number;
  orderName: string;
  awb: string | null;
  ticketId: string;
  reasonText: string;
  category: string;
  action: "AUTO_REPLIED" | "FLAGGED";
  replyText: string | null;
  createdAt: string;
}

function AutoReplyRulesModal({ onClose }: { onClose: () => void }) {
  const [rules, setRules] = useState<NdrReplyRule[]>([]);
  const [log, setLog] = useState<NdrAutoReplyLogEntry[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [savingEnabled, setSavingEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [runResult, setRunResult] = useState<string>("");
  const [tab, setTab] = useState<"rules" | "log">("rules");

  const load = useCallback(async () => {
    setLoading(true); setErr("");
    try {
      const [rulesRes, logRes] = await Promise.all([
        fetch("/api/shipmozo/ndr/auto-reply/rules").then((r) => r.json()),
        fetch("/api/shipmozo/ndr/auto-reply/log").then((r) => r.json()),
      ]);
      if (rulesRes.ok) { setRules(rulesRes.rules); setEnabled(rulesRes.autoReplyEnabled); }
      if (logRes.ok) setLog(logRes.entries);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load auto-reply settings");
    }
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  const saveRule = async (id: number, patch: Partial<Pick<NdrReplyRule, "description" | "replyText" | "active">>) => {
    setRules((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r))); // optimistic
    setSaving(id);
    await fetch("/api/shipmozo/ndr/auto-reply/rules", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, ...patch }),
    }).catch(() => {});
    setSaving(null);
  };

  const saveEnabled = async (v: boolean) => {
    setEnabled(v);
    setSavingEnabled(true);
    await fetch("/api/shipmozo/ndr/auto-reply/rules", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ autoReplyEnabled: v }),
    }).catch(() => {});
    setSavingEnabled(false);
  };

  const runNow = async () => {
    setRunning(true); setRunResult("");
    try {
      const r = await fetch("/api/shipmozo/ndr/auto-reply/run", { method: "POST" });
      const d = await r.json();
      setRunResult(d.ok
        ? `Checked ${d.checked} — ${d.autoReplied} auto-replied, ${d.flagged} flagged, ${d.skipped} skipped (unchanged)${d.errors?.length ? `, ${d.errors.length} errors` : ""}.`
        : `Run failed: ${d.errors?.[0]?.error ?? "unknown error"}`);
      load();
    } catch (e) {
      setRunResult(`Run failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    setRunning(false);
  };

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, padding: "20px" }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "12px", padding: "20px 24px", width: "620px", maxWidth: "95vw", maxHeight: "85vh", display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
          <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}><BoltIcon />NDR Auto-Reply</div>
          <button onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", fontSize: "16px", color: C.faint }}>×</button>
        </div>

        <div style={{ background: "#f1eeff", border: "1px solid #d6dbe6", borderRadius: "8px", padding: "10px 12px", marginBottom: "12px", fontSize: "11px", color: "#7c3aed" }}>
          Classifies each open NDR ticket&apos;s live courier reason into a category, then either auto-sends that category&apos;s reply or flags it for your review if it reads as a customer cancellation — never both. Runs every 5 min automatically; use Run Now to trigger a pass immediately.
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "12px", padding: "8px 10px", background: C.field, borderRadius: "8px" }}>
          <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", color: C.ink, cursor: "pointer" }}>
            <input type="checkbox" checked={enabled} disabled={savingEnabled} onChange={(e) => saveEnabled(e.target.checked)} />
            Auto-reply enabled {enabled ? "" : "(paused — nothing will auto-send or auto-flag until re-enabled)"}
          </label>
          <button onClick={runNow} disabled={running} style={btn(!running)}>{running ? "Running…" : "Run Now"}</button>
        </div>
        {runResult && <Note kind={runResult.startsWith("Run failed") ? "err" : "ok"}>{runResult}</Note>}

        <div style={{ display: "flex", gap: "4px", marginTop: "10px", marginBottom: "12px", borderBottom: `1px solid ${C.border}` }}>
          {(["rules", "log"] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)} style={{ background: "none", border: "none", borderBottom: tab === t ? "2px solid #4a54e1" : "2px solid transparent", padding: "6px 10px", fontSize: "12px", fontWeight: 600, color: tab === t ? "#4a54e1" : C.faint, cursor: "pointer" }}>
              {t === "rules" ? "Rules" : `Audit Log (${log.length})`}
            </button>
          ))}
        </div>

        {loading ? (
          <div style={{ color: C.faint, fontSize: "12px", textAlign: "center", padding: "20px" }}>Loading…</div>
        ) : err ? (
          <Note kind="err">{err}</Note>
        ) : tab === "rules" ? (
          <div style={{ overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: "10px" }}>
            {rules.map((r) => (
              <div key={r.id} style={{ padding: "10px", background: r.category === "CUSTOMER_CANCELLED" ? "#fef2f2" : C.field, borderRadius: "8px", border: r.category === "CUSTOMER_CANCELLED" ? "1px solid #fecaca" : "none" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "6px" }}>
                  <span style={{ fontSize: "11px", fontWeight: 700, color: r.category === "CUSTOMER_CANCELLED" ? "#dc2f4a" : C.ink }}>
                    {r.label} {r.category === "CUSTOMER_CANCELLED" && "— FLAG ONLY, NEVER AUTO-REPLIES"}
                  </span>
                  <label style={{ display: "flex", alignItems: "center", gap: "4px", fontSize: "10px", color: C.faint }}>
                    <input type="checkbox" checked={r.active} onChange={(e) => saveRule(r.id, { active: e.target.checked })} /> active
                  </label>
                </div>
                <textarea
                  value={r.description}
                  onChange={(e) => setRules((prev) => prev.map((x) => (x.id === r.id ? { ...x, description: e.target.value } : x)))}
                  onBlur={(e) => saveRule(r.id, { description: e.target.value })}
                  rows={2}
                  placeholder="Classifier guidance / example phrasings…"
                  style={{ width: "100%", background: "#fff", border: `1px solid ${C.fieldBorder}`, borderRadius: "6px", padding: "6px 8px", fontSize: "11px", outline: "none", marginBottom: "6px", resize: "vertical" }}
                />
                {r.category !== "CUSTOMER_CANCELLED" && (
                  <textarea
                    value={r.replyText ?? ""}
                    onChange={(e) => setRules((prev) => prev.map((x) => (x.id === r.id ? { ...x, replyText: e.target.value } : x)))}
                    onBlur={(e) => saveRule(r.id, { replyText: e.target.value })}
                    rows={2}
                    placeholder="Reply text sent to the ticket…"
                    style={{ width: "100%", background: "#fff", border: `1px solid ${C.fieldBorder}`, borderRadius: "6px", padding: "6px 8px", fontSize: "11px", outline: "none", resize: "vertical" }}
                  />
                )}
                {saving === r.id && <span style={{ fontSize: "9px", color: C.faint }}>saving…</span>}
              </div>
            ))}
          </div>
        ) : (
          <div style={{ overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: "6px" }}>
            {log.length === 0 && <div style={{ fontSize: "11px", color: C.faint, textAlign: "center", padding: "20px" }}>No auto-reply activity yet.</div>}
            {log.map((e) => (
              <div key={e.id} style={{ padding: "8px 10px", background: e.action === "FLAGGED" ? "#fef2f2" : "#f0fdf4", borderRadius: "6px", fontSize: "11px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600, color: e.action === "FLAGGED" ? "#dc2f4a" : "#0f9960" }}>
                  <span>{e.orderName || e.ticketId} — {e.action === "FLAGGED" ? "Flagged for review" : "Auto-replied"} ({e.category})</span>
                  <span style={{ color: C.faint, fontWeight: 400 }}>{toISTDate(e.createdAt)}</span>
                </div>
                <div style={{ color: C.dim, marginTop: "2px" }}>Reason: {e.reasonText}</div>
                {e.replyText && <div style={{ color: C.faint, marginTop: "2px" }}>Reply: {e.replyText}</div>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function NdrTab({ dateFrom, dateTo }: { dateFrom: string; dateTo: string }) {
  const [orders, setOrders] = useState<NdrOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [rowState, setRowState] = useState<Record<string, { busy: boolean; msg?: { kind: "ok" | "err"; text: string } }>>({});
  const [bulk, setBulk] = useState<{ running: boolean; done: number; total: number; ok: number; fail: number; alreadyOpen: number } | null>(null);
  const [scanNote, setScanNote] = useState("");
  const [tracking, setTracking] = useState<Record<string, NdrTracking>>({});
  const [trackingLoading, setTrackingLoading] = useState(false);
  const [chatTicket, setChatTicket] = useState<{ id: string; order: string | null } | null>(null);
  const [aiRulesOpen, setAiRulesOpen] = useState(false);
  const [autoReplyOpen, setAutoReplyOpen] = useState(false);
  const [flagged, setFlagged] = useState<Record<string, string>>({}); // ticketId -> reasonText
  const [showCancelled, setShowCancelled] = useState(false);
  // AI re-delivery calls (Zyvor only): live state from polling overrides the
  // list's aiCall until the next list refresh.
  const routeParams = useParams<{ store?: string }>();
  const aiCallingAvailable = routeParams?.store === "zyvor";
  const [aiOverride, setAiOverride] = useState<Record<string, NdrAiCallInfo>>({});
  const [aiBusy, setAiBusy] = useState<Record<string, boolean>>({});
  const [aiErr, setAiErr] = useState<Record<string, string>>({});
  const [callAll, setCallAll] = useState<{ running: boolean; done: number; total: number; current: string | null; agreed: number; refused: number; other: number; skipped: number } | null>(null);
  const stopCallAllRef = useRef(false);
  const [transcriptOrder, setTranscriptOrder] = useState<string | null>(null);

  const loadFlags = useCallback(() => {
    fetch("/api/shipmozo/ndr/auto-reply/flags")
      .then((r) => r.json())
      .then((d) => { if (d.ok) setFlagged(Object.fromEntries(d.flagged.map((f: { ticketId: string; reasonText: string }) => [f.ticketId, f.reasonText]))); })
      .catch(() => {});
  }, []);
  useEffect(() => { loadFlags(); }, [loadFlags, orders]);

  // Fetch live tracking for the currently-listed NDR orders (~23, well under
  // rate limit) whenever the order list itself (re)loads — pooled + short-TTL
  // cached server-side in fetchNdrTrackingBulk, so a re-mount within a few
  // minutes doesn't re-hit the panel.
  useEffect(() => {
    const awbs = orders.map((o) => o.awb).filter((a): a is string => Boolean(a));
    if (awbs.length === 0) { setTracking({}); return; }
    setTrackingLoading(true);
    fetch("/api/shipmozo/ndr/track", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ awbs }) })
      .then((r) => r.json())
      .then((d) => { if (d.ok) setTracking(d.data ?? {}); })
      .catch(() => {})
      .finally(() => setTrackingLoading(false));
  }, [orders]);

  const load = useCallback(async (force?: boolean) => {
    if (!dateFrom || !dateTo) return; // shared range not resolved yet (first paint) — wait rather than double-fetch
    setLoading(true); setErr(""); setScanNote("");
    try {
      const params = new URLSearchParams({ dateFrom, dateTo });
      if (force) params.set("force", "1");
      const r = await fetch(`/api/shipmozo/ndr/list?${params.toString()}`);
      const d = await r.json();
      if (!d.ok) {
        setErr(d.stage ? `[${d.stage}] ${d.error ?? "ndr list failed"}` : (d.error ?? "ndr list failed"));
      } else {
        setOrders(d.data ?? []);
        if (typeof d.total === "number") {
          setScanNote(`Panel reports ${d.total} NDR order${d.total !== 1 ? "s" : ""} for this date range.`);
        }
      }
    } catch (e) {
      // fetch()/`.json()` itself threw — e.g. the request never got a JSON
      // response at all (nginx 504 HTML on a slow sweep is the known case).
      setErr(`Request failed before a response was received: ${e instanceof Error ? e.message : String(e)}`);
    }
    setLoading(false);
  }, [dateFrom, dateTo]);
  useEffect(() => { load(); }, [load]);

  // Courier tracking confirms the customer refused/cancelled (the NDR Comments
  // "Cancelled" badge) — nothing left to act on, so these drop out of the list
  // and out of bulk auto-raise. Known only once tracking loads, hence client-side.
  const isCancelled = useCallback((o: NdrOrder) => Boolean(o.awb && tracking[o.awb]?.ok && tracking[o.awb].refused), [tracking]);
  const cancelledCount = useMemo(() => orders.filter(isCancelled).length, [orders, isCancelled]);
  const visibleOrders = useMemo(() => (showCancelled ? orders : orders.filter((o) => !isCancelled(o))), [orders, showCancelled, isCancelled]);
  const actionableOrders = useMemo(() => orders.filter((o) => !isCancelled(o)), [orders, isCancelled]);

  const setRow = (id: string, patch: Partial<{ busy: boolean; msg?: { kind: "ok" | "err"; text: string } }>) => {
    setRowState((p) => ({ ...p, [id]: { ...p[id], ...patch } }));
  };

  const reattempt = useCallback(async (o: NdrOrder, addressNotes?: string): Promise<"raised" | "alreadyOpen" | "failed"> => {
    setRow(o.id, { busy: true, msg: undefined });
    try {
      const r = await fetch("/api/shipmozo/ndr/reattempt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: o.shipmozoId ?? o.order, awb: o.awb, addressNotes }),
      });
      const d = await r.json();
      if (!d.ok) { setRow(o.id, { busy: false, msg: { kind: "err", text: d.error ?? "Failed to raise ticket" } }); return "failed"; }
      if (d.alreadyOpen) { setRow(o.id, { busy: false, msg: { kind: "ok", text: `Already open${d.ticketId ? ` (${d.ticketId})` : ""}` } }); return "alreadyOpen"; }
      setRow(o.id, { busy: false, msg: { kind: "ok", text: `Ticket raised ✓${d.ticketId ? ` (${d.ticketId})` : ""}` } });
      return "raised";
    } catch {
      setRow(o.id, { busy: false, msg: { kind: "err", text: "Failed to raise ticket" } });
      return "failed";
    }
  }, []);

  const markRto = useCallback(async (o: NdrOrder) => {
    setRow(o.id, { busy: true, msg: undefined });
    try {
      const r = await fetch("/api/shipmozo/ndr/rto", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: o.shipmozoId ?? o.order, awb: o.awb }),
      });
      const d = await r.json();
      if (!d.ok) { setRow(o.id, { busy: false, msg: { kind: "err", text: d.error ?? "Failed to queue RTO" } }); return; }
      setRow(o.id, { busy: false, msg: { kind: "ok", text: "RTO queued" } });
    } catch {
      setRow(o.id, { busy: false, msg: { kind: "err", text: "Failed to queue RTO" } });
    }
  }, []);

  const effectiveAi = useCallback((o: NdrOrder): NdrAiCallInfo | null => (o.order ? aiOverride[o.order] ?? o.aiCall : null), [aiOverride]);

  // Polls the order's NdrAiCall row until the call reports a result (or the
  // wait runs out) and returns the final row.
  const pollAiCall = useCallback(async (orderName: string, maxMs = 8 * 60_000): Promise<NdrAiCallInfo | null> => {
    const started = Date.now();
    let last: NdrAiCallInfo | null = null;
    while (Date.now() - started < maxMs) {
      await new Promise((res) => setTimeout(res, 4000));
      try {
        const r = await fetch(`/api/shipmozo/ndr/ai-call?orders=${encodeURIComponent(orderName)}`);
        const d = await r.json();
        const row = d.ok ? d.calls?.[0] : null;
        if (row) {
          last = {
            status: row.status, outcome: row.outcome, attempts: row.attempts, lastCalledAt: row.lastCalledAt,
            summary: row.summary, preferredDate: row.preferredDate, preferredTime: row.preferredTime,
            addressNote: row.addressNote, alternatePhone: row.alternatePhone, ticketAction: row.ticketAction,
            deliveryAddress: row.deliveryAddress, addressStatus: row.addressStatus, correctedAddress: row.correctedAddress,
          };
          setAiOverride((p) => ({ ...p, [orderName]: last as NdrAiCallInfo }));
          if (row.status !== "CALLING") return last;
        }
      } catch { /* transient — keep polling */ }
    }
    return last;
  }, []);

  const placeAiCall = useCallback(async (o: NdrOrder, bulk: boolean): Promise<{ ok: boolean; reason?: string; error?: string }> => {
    if (!o.order) return { ok: false, error: "No order number" };
    const name = o.order;
    setAiBusy((p) => ({ ...p, [name]: true }));
    setAiErr((p) => { const n = { ...p }; delete n[name]; return n; });
    try {
      const r = await fetch("/api/shipmozo/ndr/ai-call", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderName: name, bulk }) });
      const d = await r.json();
      if (!d.ok) {
        setAiErr((p) => ({ ...p, [name]: d.error ?? "Call failed" }));
        return { ok: false, reason: d.reason, error: d.error };
      }
      setAiOverride((p) => ({ ...p, [name]: { ...(p[name] ?? o.aiCall ?? { attempts: 0, lastCalledAt: null, summary: null, preferredDate: null, preferredTime: null, addressNote: null, alternatePhone: null, ticketAction: null, outcome: null }), status: "CALLING", outcome: null, addressStatus: null, correctedAddress: null, lastCalledAt: new Date().toISOString() } as NdrAiCallInfo }));
      return { ok: true };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      setAiErr((p) => ({ ...p, [name]: error }));
      return { ok: false, error };
    } finally {
      setAiBusy((p) => ({ ...p, [name]: false }));
    }
  }, []);

  const onAiCallClick = async (o: NdrOrder) => {
    if (!o.order) return;
    if (!window.confirm(`Call the customer of ${o.order} now with the AI agent? If they agree to a re-delivery, the agreed day/time is posted on the reattempt ticket automatically (a new ticket is raised if none is open).`)) return;
    const placed = await placeAiCall(o, false);
    if (placed.ok) void pollAiCall(o.order);
  };

  // NDR table filters: AI call result + attempts. The table, AI Call All and
  // "Auto-raise reattempt for all" all act on the filtered rows.
  const [resultFilter, setResultFilter] = useState<string[]>([]);
  const [callAllAttempts, setCallAllAttempts] = useState<AttemptsChoice>([]);
  const matchesResult = useCallback((o: NdrOrder) => resultFilter.length === 0 || resultFilter.includes(ndrResultKey(effectiveAi(o))), [resultFilter, effectiveAi]);
  const matchesAttemptsFilter = useCallback((o: NdrOrder) => matchesAttempts(effectiveAi(o)?.attempts ?? 0, callAllAttempts), [callAllAttempts, effectiveAi]);
  const filteredVisible = useMemo(() => visibleOrders.filter((o) => matchesResult(o) && matchesAttemptsFilter(o)), [visibleOrders, matchesResult, matchesAttemptsFilter]);
  const filteredActionable = useMemo(() => actionableOrders.filter((o) => matchesResult(o) && matchesAttemptsFilter(o)), [actionableOrders, matchesResult, matchesAttemptsFilter]);
  const filtersActive = resultFilter.length > 0 || callAllAttempts.length > 0;

  // Orders Call All dials. With no result filter: not courier-refused (hidden
  // rows), not already confirmed or refused on a call, not already
  // agreed/refused via AI. When a result is picked (e.g. "Re-delivery
  // agreed"), staff chose that group on purpose, so only live calls are skipped.
  const callAllTargets = useMemo(() => filteredActionable.filter((o) => {
    if (!o.order) return false;
    const ai = effectiveAi(o);
    if (ai?.status === "CALLING") return false;
    if (resultFilter.length > 0) return true;
    // An AI agree/refuse also sets this badge (lib/voiceAgent/ndrCalling.ts).
    if (o.ndrCallOutcome === "CALL_CONFIRMED" || o.ndrCallOutcome === "REFUSED_ON_CALL") return false;
    return !(ai?.outcome === "reattempt" || ai?.outcome === "refused");
  }), [filteredActionable, effectiveAi, resultFilter]);

  // Runs up to NDR_CALL_ALL_CONCURRENCY calls at once: as soon as one call
  // reports its result, the next order is dialled. The voice agent enforces
  // its own concurrent-call cap too; an "agent_busy" answer (nothing dialled)
  // puts the order back in the queue to retry a few seconds later.
  const runCallAll = async () => {
    const targets = callAllTargets;
    if (targets.length === 0) return;
    if (!window.confirm(`Call ${targets.length} NDR customer${targets.length !== 1 ? "s" : ""} with the AI agent, ${NDR_CALL_ALL_CONCURRENCY} at a time? Agreed re-delivery slots are posted on the reattempt tickets automatically. ${resultFilter.length === 0 ? "Already confirmed/refused orders" : "Customer-cancelled orders"}${resultFilter.length === 0 && cancelledCount > 0 ? ` and ${cancelledCount} courier-refused order(s)` : ""} are skipped.`)) return;
    stopCallAllRef.current = false;
    const queue = [...targets];
    const active = new Set<string>();
    const tally = { agreed: 0, refused: 0, other: 0, skipped: 0 };
    let done = 0;
    const publish = (running: boolean) => setCallAll({ running, done, total: targets.length, current: active.size ? [...active].join(", ") : null, ...tally });
    publish(true);

    const worker = async () => {
      while (!stopCallAllRef.current) {
        const o = queue.shift();
        if (!o) return;
        const name = o.order as string;
        const placed = await placeAiCall(o, true);
        if (!placed.ok && (placed.reason === "agent_unavailable" || placed.reason === "db_unavailable")) {
          // OpenAI unusable (credits / key), or the database can't record
          // calls: stop the whole run instead of dialling more customers.
          if (!stopCallAllRef.current) window.alert(`AI Call All stopped: ${placed.error}`);
          stopCallAllRef.current = true;
          return;
        }
        if (!placed.ok && placed.reason === "agent_busy") {
          queue.push(o); // nothing was dialled — try again once a slot frees
          await new Promise((res) => setTimeout(res, 8000));
          continue;
        }
        if (!placed.ok) {
          tally.skipped++;
        } else {
          active.add(name); publish(true);
          const final = await pollAiCall(name);
          active.delete(name);
          if (final?.outcome === "reattempt") tally.agreed++;
          else if (final?.outcome === "refused") tally.refused++;
          else tally.other++;
        }
        done++;
        publish(true);
        await new Promise((res) => setTimeout(res, 1500)); // don't hit Plivo with a burst of dials
      }
    };
    await Promise.all(Array.from({ length: Math.min(NDR_CALL_ALL_CONCURRENCY, targets.length) }, () => worker()));
    publish(false);
  };

  const onReattemptClick = (o: NdrOrder) => {
    // Already has an open ticket — open its conversation instead of raising
    // a duplicate. o.ticketId is the live webparex numeric id (user_ticket_id).
    if (o.ticketId) {
      setChatTicket({ id: o.ticketId, order: o.order });
      return;
    }
    const notes = window.prompt("Comment for the reattempt ticket:", "Please arrange urgent delivery");
    if (notes === null) return; // cancelled
    if (!window.confirm(`Raise a real "Reattempt shipment" support ticket for ${o.order ?? o.id} on the Shipmozo panel? This is a live action, not a local note.`)) return;
    reattempt(o, notes || undefined);
  };

  const onMarkRtoClick = (o: NdrOrder) => {
    if (!window.confirm(`Queue ${o.order ?? o.id} for RTO? This records the decision locally — no confirmed RTO ticket category yet, so it won't be submitted automatically.`)) return;
    markRto(o);
  };

  const autoRaiseAll = async () => {
    const targets = filteredActionable;
    if (targets.length === 0) return;
    if (!window.confirm(`Raise "Reattempt shipment" tickets for ${filtersActive ? "the" : "all"} ${targets.length} ${filtersActive ? "filtered " : ""}NDR orders? Already-open tickets are skipped automatically — safe to re-run.${cancelledCount > 0 ? ` ${cancelledCount} customer-cancelled order(s) excluded.` : ""}`)) return;
    setBulk({ running: true, done: 0, total: targets.length, ok: 0, fail: 0, alreadyOpen: 0 });
    let ok = 0, fail = 0, alreadyOpen = 0;
    for (let i = 0; i < targets.length; i++) {
      const outcome = await reattempt(targets[i]);
      if (outcome === "raised") ok++;
      else if (outcome === "alreadyOpen") alreadyOpen++;
      else fail++;
      setBulk({ running: true, done: i + 1, total: targets.length, ok, fail, alreadyOpen });
      if (i < targets.length - 1) await new Promise((res) => setTimeout(res, 900 + Math.random() * 400));
    }
    setBulk({ running: false, done: targets.length, total: targets.length, ok, fail, alreadyOpen });
  };

  return (
    <>
      {chatTicket && <TicketChatModal ticketId={chatTicket.id} orderLabel={chatTicket.order} onClose={() => setChatTicket(null)} />}
      {transcriptOrder && <NdrTranscriptModal orderName={transcriptOrder} onClose={() => setTranscriptOrder(null)} />}
      {aiRulesOpen && <AiRulesModal onClose={() => setAiRulesOpen(false)} />}
      {autoReplyOpen && <AutoReplyRulesModal onClose={() => { setAutoReplyOpen(false); loadFlags(); }} />}

      <div style={{ background: "#f1eeff", border: `1px solid #d6dbe6`, borderRadius: "8px", padding: "10px 14px", marginBottom: "14px", fontSize: "12px", color: "#7c3aed" }}>
        NDR list is pulled from the real Shipmozo panel endpoint (the same multi-condition filter the panel UI itself uses) — uses the date range set above. Reattempt raises a real support ticket (category: Reattempt shipment) with an urgent-delivery request — already-open tickets are detected and skipped, not duplicated; clicking Reattempt on an order that already has one opens its conversation instead. Mark RTO still records locally only (no confirmed RTO ticket category yet).
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px", flexWrap: "wrap", gap: "10px" }}>
        <button onClick={autoRaiseAll} disabled={bulk?.running || loading || trackingLoading || filteredActionable.length === 0} style={btn(!bulk?.running && !loading && !trackingLoading && filteredActionable.length > 0)}>
          {bulk?.running ? `Raising… (${bulk.done}/${bulk.total})` : filtersActive ? `Auto-raise reattempt for filtered (${filteredActionable.length})` : "Auto-raise reattempt for all"}
        </button>
        {aiCallingAvailable && (
          callAll?.running ? (
            <span style={{ display: "inline-flex", alignItems: "center", gap: "10px" }}>
              <span style={{ fontSize: "12px", color: C.ink }}>
                <PhoneIcon />{callAll.done} of {callAll.total} done{callAll.current ? ` · on call: ${callAll.current}` : ""}
              </span>
              <button onClick={() => { stopCallAllRef.current = true; }} title="Stop dialling new customers; calls already in progress finish normally" style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: "6px", padding: "6px 12px", fontSize: "12px", fontWeight: 600, color: "#dc2f4a", cursor: "pointer" }}>
                ■ Stop Call All
              </button>
            </span>
          ) : (
            <button onClick={runCallAll} disabled={loading || trackingLoading || callAllTargets.length === 0} style={btn(!loading && !trackingLoading && callAllTargets.length > 0)} title="AI agent calls each NDR customer in turn to arrange a re-delivery">
              <PhoneIcon />AI Call All ({callAllTargets.length})
            </button>
          )
        )}
        <div style={{ display: "flex", gap: "8px" }}>
          <button onClick={() => setAiRulesOpen(true)} style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: "6px", padding: "7px 14px", fontSize: "13px", color: "#4a54e1", cursor: "pointer" }}>
            <BotIcon />AI Rules
          </button>
          <button onClick={() => setAutoReplyOpen(true)} style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: "6px", padding: "7px 14px", fontSize: "13px", color: "#4a54e1", cursor: "pointer" }}>
            <BoltIcon />Auto-Reply
          </button>
          <button onClick={() => load(true)} disabled={loading} style={btn(!loading)}>{loading ? "Loading…" : "Refresh"}</button>
        </div>
      </div>

      {callAll && !callAll.running && callAll.total > 0 && (
        <Note kind="ok">AI Call All {callAll.done < callAll.total ? "stopped" : "finished"} — {callAll.done} of {callAll.total} called: {callAll.agreed} re-delivery agreed, {callAll.refused} refused, {callAll.other} no decision / not answered, {callAll.skipped} skipped.</Note>
      )}
      {bulk && !bulk.running && bulk.total > 0 && (
        <Note kind={bulk.fail === 0 ? "ok" : "warn"}>Auto-raise complete — {bulk.ok} raised, {bulk.alreadyOpen} already open, {bulk.fail} failed (of {bulk.total}).</Note>
      )}
      {err && <Note kind="err">{err}</Note>}
      {!err && scanNote && <Note kind="ok">{scanNote}</Note>}

      <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", overflow: "hidden", marginTop: "14px" }}>
        <div style={{ padding: "14px 18px", borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between" }}>
          <span style={{ display: "flex", gap: "16px", alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>NDR Orders</span>
            {aiCallingAvailable && (
              <>
                <CountedMultiSelect
                  label="AI call result"
                  options={NDR_RESULT_FILTERS
                    .map((f) => ({ value: f.key, label: f.label, count: actionableOrders.filter((o) => matchesAttemptsFilter(o) && ndrResultKey(effectiveAi(o)) === f.key).length }))
                    .filter((f) => f.count > 0 || resultFilter.includes(f.value))}
                  value={resultFilter}
                  onChange={setResultFilter}
                  disabled={Boolean(callAll?.running)}
                />
                <AttemptsFilter counts={actionableOrders.filter(matchesResult).map((o) => effectiveAi(o)?.attempts ?? 0)} value={callAllAttempts} onChange={setCallAllAttempts} disabled={Boolean(callAll?.running)} />
                {filtersActive && (
                  <button onClick={() => { setResultFilter([]); setCallAllAttempts([]); }} style={{ background: "none", border: "none", padding: 0, fontSize: "12px", color: "#4a54e1", cursor: "pointer" }}>Clear filters</button>
                )}
              </>
            )}
          </span>
          <span style={{ fontSize: "12px", color: C.faint, display: "flex", gap: "10px", alignItems: "center" }}>
            {filtersActive ? `${filteredActionable.length} of ${actionableOrders.length}` : actionableOrders.length} flagged
            {cancelledCount > 0 && (
              <button onClick={() => setShowCancelled((v) => !v)} style={{ background: "none", border: "none", padding: 0, fontSize: "12px", color: "#4a54e1", cursor: "pointer" }}>
                {showCancelled ? `Hide ${cancelledCount} customer-cancelled` : `${cancelledCount} customer-cancelled hidden · show`}
              </button>
            )}
          </span>
        </div>
        {loading ? (
          <div style={{ padding: "32px", textAlign: "center", color: C.faint }}>Loading from panel…</div>
        ) : filteredVisible.length === 0 ? (
          <div style={{ padding: "32px", textAlign: "center", color: C.faint }}>{visibleOrders.length === 0 ? "No NDR orders right now." : "No NDR orders match these filters."}</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                  {["Order", "Customer", "AWB", "Courier", "Status", "Type", "Cost", "NDR Comments", ...(aiCallingAvailable ? ["Attempts"] : []), "Shipmozo ID", "Est. Delivery", "Synced", "NDR Actions"].map((h) => (
                    <th key={h} style={{ padding: "10px 12px", textAlign: "left", color: C.faint, fontWeight: 600, whiteSpace: "nowrap" }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredVisible.map((o) => {
                  const rs = rowState[o.id];
                  return (
                    <tr key={o.id} style={{ borderBottom: `1px solid ${C.border}`, opacity: isCancelled(o) ? 0.55 : 1 }}>
                      <td style={{ padding: "11px 12px", color: C.ink, fontWeight: 600 }}>{o.order ?? "—"}</td>
                      <td style={{ padding: "11px 12px", color: C.dim }}>
                        <CustomerNameCell name={o.customer} orderCreatedAt={o.orderCreatedAt} lineItems={o.lineItems} />
                        {o.customerPhone && <div style={{ fontSize: "10px", color: C.faint, marginTop: "2px" }}>{o.customerPhone}</div>}
                      </td>
                      <td style={{ padding: "11px 12px", color: C.dim, fontFamily: "monospace", fontSize: "11px" }}>
                        {o.awb ?? "—"}
                        {o.ticketId && <div style={{ color: C.faint, fontSize: "10px", marginTop: "2px" }}>Ticket: {o.ticketId}</div>}
                        {o.ticketId && flagged[o.ticketId] && (
                          <div title={`Reason: ${flagged[o.ticketId]}`} style={{ marginTop: "3px", fontSize: "9px", fontWeight: 700, color: "#dc2f4a", background: "#fef2f2", border: "1px solid #fecaca", borderRadius: "4px", padding: "2px 5px", display: "inline-block", cursor: "help" }}>
                            ⚑ Needs review — customer cancelled
                          </div>
                        )}
                      </td>
                      <td style={{ padding: "11px 12px", color: C.dim }}>{o.courier ?? "—"}</td>
                      <td style={{ padding: "11px 12px" }}>
                        <StatusBadge status={o.status ?? "pending"} />
                        {o.tags.length > 0 && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: "3px", marginTop: "4px" }}>
                            {o.tags.map((t) => (
                              <span key={t} style={{ fontSize: "9px", fontWeight: 600, padding: "1px 6px", borderRadius: "8px", background: "rgba(136,136,170,0.15)", color: C.dim }}>{t}</span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: "11px 12px", color: C.dim }}>{paymentTypeLabel(o.type, o.tags) ?? "—"}</td>
                      <td style={{ padding: "11px 12px", color: o.cost ? C.ink : C.faint }}>{o.cost ? inr(o.cost) : "—"}</td>
                      <td style={{ padding: "11px 12px" }}>
                        <NdrCommentsCell tracking={o.awb ? tracking[o.awb] : undefined} loading={trackingLoading} orderName={o.order} ndrCallOutcome={o.ndrCallOutcome} />
                      </td>
                      {aiCallingAvailable && (
                        <td style={{ padding: "11px 12px", color: C.dim }} title="AI re-delivery calls placed for this order">{effectiveAi(o)?.attempts ?? 0}</td>
                      )}
                      <td style={{ padding: "11px 12px", color: C.accent, fontFamily: "monospace", fontSize: "11px" }}>{o.shipmozoId ?? "—"}</td>
                      <td style={{ padding: "11px 12px", color: C.dim, fontSize: "11px" }}>{o.estDelivery ? toISTDate(o.estDelivery) : "—"}</td>
                      <td style={{ padding: "11px 12px", color: C.faint, fontSize: "11px" }}>{o.synced ? toISTDate(o.synced) : "—"}</td>
                      <td style={{ padding: "11px 12px" }}>
                        <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                          <div style={{ display: "flex", gap: "6px" }}>
                            <button onClick={() => onReattemptClick(o)} disabled={rs?.busy} style={{ ...menuItem, width: "auto", display: "inline-block", border: `1px solid ${C.border}`, borderRadius: "6px", padding: "4px 10px", color: rs?.busy ? C.faint : "#4a54e1" }}>
                              {rs?.busy ? "…" : o.ticketId ? "View Ticket" : "Reattempt"}
                            </button>
                            <button onClick={() => onMarkRtoClick(o)} disabled={rs?.busy} style={{ ...menuItem, width: "auto", display: "inline-block", border: `1px solid ${C.border}`, borderRadius: "6px", padding: "4px 10px", color: rs?.busy ? C.faint : "#dc2f4a" }}>
                              {rs?.busy ? "…" : "Mark RTO"}
                            </button>
                          </div>
                          {aiCallingAvailable && o.order && (
                            <button onClick={() => setTranscriptOrder(o.order)} style={{ ...menuItem, width: "auto", alignSelf: "flex-start", display: "inline-block", border: `1px solid ${C.border}`, borderRadius: "6px", padding: "4px 10px", color: "#4a54e1" }}>
                              <NoteIcon size={12} />Call transcript
                            </button>
                          )}
                          {rs?.msg && (
                            <span style={{ fontSize: "10px", fontWeight: 600, color: rs.msg.kind === "ok" ? "#0f9960" : "#dc2f4a" }}>{rs.msg.text}</span>
                          )}
                          {aiCallingAvailable && (
                            <NdrAiCallCell
                              ai={effectiveAi(o)}
                              busy={Boolean(o.order && aiBusy[o.order])}
                              disabled={!o.order || Boolean(callAll?.running)}
                              onCall={() => onAiCallClick(o)}
                            />
                          )}
                          {o.order && aiErr[o.order] && (
                            <span style={{ fontSize: "10px", fontWeight: 600, color: "#dc2f4a", maxWidth: "190px" }}>{aiErr[o.order]}</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

/* ─────────────────────────── Out For Delivery ─────────────────────────── */
// Monitoring-only list, real webparex panel endpoint (see /api/shipmozo/ofd.ts)
// — same architecture as NDR above (fixed multi-condition filter, one list
// call, local Order join for the Customer hover) but no reattempt/RTO/call
// actions: just the list plus ticket visibility. Reuses NDR's TicketChatModal
// as-is (generic ticket-by-numeric-id viewer/poster, not NDR-specific).

interface OfdOrder {
  id: string;
  order: string | null;
  customer: string | null;
  shipmozoId: string | null;
  awb: string | null;
  courier: string | null;
  type: string | null;
  status: string | null;
  cost: number | null;
  estDelivery: string | null;
  synced: string | null;
  ticketId: string | null;
  ticketStatus: string | null;
  customerPhone: string | null;
  orderCreatedAt: string | null;
  lineItems: { title: string; quantity: number }[] | null;
  tags: string[];
}

function OutForDeliveryTab({ dateFrom, dateTo }: { dateFrom: string; dateTo: string }) {
  const [orders, setOrders] = useState<OfdOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [scanNote, setScanNote] = useState("");
  const [chatTicket, setChatTicket] = useState<{ id: string; order: string | null } | null>(null);

  const [globalSearch, setGlobalSearch] = useState("");
  const [fOrderText, setFOrderText] = useState("");
  const [fCustomerText, setFCustomerText] = useState("");
  const [fMobileText, setFMobileText] = useState("");
  const [fAwbText, setFAwbText] = useState("");
  const [fCourier, setFCourier] = useState<Set<string>>(new Set());
  const [fType, setFType] = useState<Set<string>>(new Set());
  const [fStatus, setFStatus] = useState<Set<string>>(new Set());

  const load = useCallback(async (force?: boolean) => {
    if (!dateFrom || !dateTo) return; // shared range not resolved yet (first paint) — wait rather than double-fetch
    setLoading(true); setErr(""); setScanNote("");
    try {
      const params = new URLSearchParams({ dateFrom, dateTo });
      if (force) params.set("force", "1");
      const r = await fetch(`/api/shipmozo/ofd/list?${params.toString()}`);
      const d = await r.json();
      if (!d.ok) {
        setErr(d.stage ? `[${d.stage}] ${d.error ?? "out for delivery list failed"}` : (d.error ?? "out for delivery list failed"));
      } else {
        setOrders(d.data ?? []);
        if (typeof d.total === "number") {
          setScanNote(`Panel reports ${d.total} out-for-delivery order${d.total !== 1 ? "s" : ""} for this date range.`);
        }
      }
    } catch (e) {
      setErr(`Request failed before a response was received: ${e instanceof Error ? e.message : String(e)}`);
    }
    setLoading(false);
  }, [dateFrom, dateTo]);
  useEffect(() => { load(); }, [load]);

  const distinct = useMemo(() => {
    const courier = new Set<string>(), type = new Set<string>(), status = new Set<string>();
    for (const o of orders) {
      courier.add(o.courier || NONE_VALUE);
      type.add(paymentTypeLabel(o.type, o.tags) || NONE_VALUE);
      status.add(o.status || NONE_VALUE);
    }
    const sortNoneLast = (a: string, b: string) => (a === NONE_VALUE ? 1 : b === NONE_VALUE ? -1 : a.localeCompare(b));
    return { courier: [...courier].sort(sortNoneLast), type: [...type].sort(sortNoneLast), status: [...status].sort(sortNoneLast) };
  }, [orders]);

  const globalSearchLower = globalSearch.trim().toLowerCase();
  const filtered = useMemo(() => orders.filter((o) => {
    if (globalSearchLower) {
      const hay = [o.order, o.customer, o.customerPhone, o.awb, o.courier].filter(Boolean).join(" ").toLowerCase();
      if (!hay.includes(globalSearchLower)) return false;
    }
    if (fOrderText && !(o.order ?? "").toLowerCase().includes(fOrderText.toLowerCase())) return false;
    if (fCustomerText && !(o.customer ?? "").toLowerCase().includes(fCustomerText.toLowerCase())) return false;
    if (fMobileText && !(o.customerPhone ?? "").toLowerCase().includes(fMobileText.toLowerCase())) return false;
    if (fAwbText && !(o.awb ?? "").toLowerCase().includes(fAwbText.toLowerCase())) return false;
    if (fCourier.size && !fCourier.has(o.courier || NONE_VALUE)) return false;
    if (fType.size && !fType.has(paymentTypeLabel(o.type, o.tags) || NONE_VALUE)) return false;
    if (fStatus.size && !fStatus.has(o.status || NONE_VALUE)) return false;
    return true;
  }), [orders, globalSearchLower, fOrderText, fCustomerText, fMobileText, fAwbText, fCourier, fType, fStatus]);

  return (
    <>
      {chatTicket && <TicketChatModal ticketId={chatTicket.id} orderLabel={chatTicket.order} onClose={() => setChatTicket(null)} title="Ticket" />}

      <div style={{ background: "#f1eeff", border: `1px solid #d6dbe6`, borderRadius: "8px", padding: "10px 14px", marginBottom: "14px", fontSize: "12px", color: "#7c3aed" }}>
        Monitoring list pulled from the real Shipmozo panel endpoint (same architecture as NDR) — orders currently out for delivery, uses the date range set above. Read-only: no call/NDR/cancel actions here, just visibility plus any existing support ticket.
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px", flexWrap: "wrap", gap: "10px" }}>
        <div style={{ position: "relative" }}>
          <input value={globalSearch} onChange={(e) => setGlobalSearch(e.target.value)} placeholder="Search order, customer, mobile, AWB…" style={{ ...inputStyle, width: "260px", padding: "7px 26px 7px 10px" }} />
          {globalSearch && (
            <button onClick={() => setGlobalSearch("")} title="Clear search" style={{ position: "absolute", right: "6px", top: "50%", transform: "translateY(-50%)", background: "none", border: "none", color: C.faint, cursor: "pointer", fontSize: "13px" }}>✕</button>
          )}
        </div>
        <button onClick={() => load(true)} disabled={loading} style={btn(!loading)}>{loading ? "Loading…" : "Refresh"}</button>
      </div>

      {err && <Note kind="err">{err}</Note>}
      {!err && scanNote && <Note kind="ok">{scanNote}</Note>}

      <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", overflow: "hidden", marginTop: "14px" }}>
        <div style={{ padding: "14px 18px", borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between" }}>
          <span style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>Out For Delivery</span>
          <span style={{ fontSize: "12px", color: C.faint }}>{filtered.length} of {orders.length}</span>
        </div>
        {loading ? (
          <div style={{ padding: "32px", textAlign: "center", color: C.faint }}>Loading from panel…</div>
        ) : orders.length === 0 ? (
          <div style={{ padding: "32px", textAlign: "center", color: C.faint }}>No orders out for delivery right now.</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                  {["Order", "Customer", "Mobile", "AWB", "Courier", "Status", "Type", "Cost", "Est. Delivery", "Synced", "Tickets"].map((h) => (
                    <th key={h} style={{ padding: "10px 12px", textAlign: "left", color: C.faint, fontWeight: 600, whiteSpace: "nowrap" }}>{h}</th>
                  ))}
                </tr>
                <tr style={{ borderBottom: `1px solid ${C.border}`, background: "rgba(74, 84, 225,0.04)" }}>
                  <td style={{ padding: "6px 12px" }}><TextColumnFilter value={fOrderText} onChange={setFOrderText} placeholder="Filter…" /></td>
                  <td style={{ padding: "6px 12px" }}><TextColumnFilter value={fCustomerText} onChange={setFCustomerText} placeholder="Filter…" /></td>
                  <td style={{ padding: "6px 12px" }}><TextColumnFilter value={fMobileText} onChange={setFMobileText} placeholder="Filter…" /></td>
                  <td style={{ padding: "6px 12px" }}><TextColumnFilter value={fAwbText} onChange={setFAwbText} placeholder="Filter…" /></td>
                  <td style={{ padding: "6px 12px", minWidth: "120px" }}><MultiSelectFilter options={distinct.courier} selected={fCourier} onChange={setFCourier} /></td>
                  <td style={{ padding: "6px 12px", minWidth: "110px" }}><MultiSelectFilter options={distinct.status} selected={fStatus} onChange={setFStatus} /></td>
                  <td style={{ padding: "6px 12px", minWidth: "100px" }}><MultiSelectFilter options={distinct.type} selected={fType} onChange={setFType} /></td>
                  <td /><td /><td /><td />
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr><td colSpan={11} style={{ padding: "28px", textAlign: "center", color: C.faint }}>No orders match the current filters.</td></tr>
                ) : filtered.map((o) => (
                  <tr key={o.id} style={{ borderBottom: `1px solid ${C.border}` }}>
                    <td style={{ padding: "11px 12px", color: C.ink, fontWeight: 600 }}>{o.order ?? "—"}</td>
                    <td style={{ padding: "11px 12px", color: C.dim }}>
                      <CustomerNameCell name={o.customer} orderCreatedAt={o.orderCreatedAt} lineItems={o.lineItems} />
                    </td>
                    <td style={{ padding: "11px 12px", color: C.dim, fontFamily: "monospace", fontSize: "11px" }}>{o.customerPhone ?? "—"}</td>
                    <td style={{ padding: "11px 12px", color: C.dim, fontFamily: "monospace", fontSize: "11px" }}>{o.awb ?? "—"}</td>
                    <td style={{ padding: "11px 12px", color: C.dim }}>{o.courier ?? "—"}</td>
                    <td style={{ padding: "11px 12px" }}><StatusBadge status={o.status ?? "pending"} /></td>
                    <td style={{ padding: "11px 12px", color: C.dim }}>{paymentTypeLabel(o.type, o.tags) ?? "—"}</td>
                    <td style={{ padding: "11px 12px", color: o.cost ? C.ink : C.faint }}>{o.cost ? inr(o.cost) : "—"}</td>
                    <td style={{ padding: "11px 12px", color: C.dim, fontSize: "11px" }}>{o.estDelivery ? toISTDate(o.estDelivery) : "—"}</td>
                    <td style={{ padding: "11px 12px", color: C.faint, fontSize: "11px" }}>{o.synced ? toISTDate(o.synced) : "—"}</td>
                    <td style={{ padding: "11px 12px" }}>
                      {o.ticketId ? (
                        <button onClick={() => setChatTicket({ id: o.ticketId!, order: o.order })} style={{ ...menuItem, width: "auto", display: "inline-flex", alignItems: "center", gap: "6px", border: `1px solid ${C.border}`, borderRadius: "6px", padding: "4px 10px", color: "#4a54e1" }}>
                          View Ticket
                          {o.ticketStatus && (
                            <span style={{ fontSize: "9px", fontWeight: 700, padding: "1px 6px", borderRadius: "8px", background: o.ticketStatus.toLowerCase() === "open" ? "rgba(15, 153, 96,0.15)" : "rgba(85,85,119,0.15)", color: o.ticketStatus.toLowerCase() === "open" ? "#0f9960" : C.faint }}>
                              {o.ticketStatus}
                            </span>
                          )}
                        </button>
                      ) : (
                        <span style={{ color: C.faint, fontSize: "11px" }}>No ticket</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

/* ─────────────────────────── Print Labels ─────────────────────────── */

const WAREHOUSE_FILTER_KEY = "print-labels:warehouse";

interface PrintLabelsSummary {
  total: number;
  products: { name: string; count: number }[];
  noId: { order: string | null; reason: string }[];
}

interface PrintLabelsResult {
  total: number; // pick-list order count
  labelCount: number; // actual real label pages in the PDF — reconciled against `total` below
  products: { name: string; count: number }[];
  noId: { order: string | null; reason: string }[];
  failed: { order: string | null; reason: string }[];
  sequence?: string;
  pdfUrl: string;
}

// "Last synced Xs/Xm/Xh ago" — no ticking timer, recomputed on whatever the
// next natural re-render is (rows load, refresh click, filter change); good
// enough for a staleness indicator, doesn't need second-by-second precision.
function timeAgoLabel(iso: string | null): string {
  if (!iso) return "never";
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 0) return "just now";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return `${h}h ago`;
}

function base64ToBlob(base64: string, mime: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function PrintLabelsTab({ dateFrom, dateTo }: { dateFrom: string; dateTo: string }) {
  const [summary, setSummary] = useState<PrintLabelsSummary | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<PrintLabelsResult | null>(null);
  const [err, setErr] = useState("");

  // Action-table rows + checkbox selection — lifted up from
  // OrderManagementSection (rather than kept local there) because every bulk
  // output button below (Generate Labels — which now also appends the pick
  // list as its final PDF page(s), Generate Manifest) needs the SAME ticked
  // set as the single source of truth.
  const [rows, setRows] = useState<ManagedOrderRow[]>([]);
  const [rowsLoading, setRowsLoading] = useState(true);
  const [rowsErr, setRowsErr] = useState("");
  const [rowsWarn, setRowsWarn] = useState("");
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [manifestBulkBusy, setManifestBulkBusy] = useState(false);
  const [manifestBulkMsg, setManifestBulkMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  // Part 2 — "Not Printed" is the default/prominent view so the common
  // action (print only what's new) needs no extra clicks.
  const [printFilter, setPrintFilter] = useState<"not_printed" | "printed" | "all">("not_printed");
  // Pickup warehouse filter: orders ship from more than one warehouse, and
  // each warehouse prints only its own labels. "all", a Shipmozo warehouse
  // id, or "none" (warehouse not known yet). Remembered per browser, since
  // each warehouse prints from its own computer.
  const [warehouseFilter, setWarehouseFilterState] = useState<string>("all");
  useEffect(() => {
    try { const v = localStorage.getItem(WAREHOUSE_FILTER_KEY); if (v) setWarehouseFilterState(v); } catch {}
  }, []);

  // DB-first (2026-08-26 rebuild) — this GET makes ZERO external calls. The
  // pickup-pending set is kept fresh by a background cron stage
  // (syncPickupPendingReconcile in scripts/sync-zyvor.mjs, every 5min); this
  // just reads whatever it last wrote, plus lastSyncedAt for the staleness
  // indicator below. Only the explicit Refresh button (doRefresh) below
  // triggers a live webparex call now.
  const loadRows = useCallback(async () => {
    if (!dateFrom || !dateTo) return;
    setRowsLoading(true); setRowsErr(""); setRowsWarn("");
    try {
      const r = await fetch(`/api/shipmozo/order-management/list?${new URLSearchParams({ dateFrom, dateTo }).toString()}`);
      const d = await r.json();
      if (!d.ok) setRowsErr(d.error ?? "Failed to load orders");
      else {
        setRows(d.rows);
        setLastSyncedAt(d.lastSyncedAt ?? null);
        // Default selection = the not-printed subset (the common action is
        // "print only what's new") — user can still tick/untick freely.
        // Rows of other warehouses may be ticked here; selectedRows below
        // only ever takes the chosen warehouse's.
        setSelectedIds(new Set(d.rows.filter((row: ManagedOrderRow) => !row.labelPrinted).map((row: ManagedOrderRow) => row.id)));
      }
    } catch {
      setRowsErr("Failed to load orders");
    }
    setRowsLoading(false);
  }, [dateFrom, dateTo]);
  useEffect(() => { loadRows(); }, [loadRows]);

  // The ONLY path that calls webparex synchronously from this tab — explicit
  // user click, HIGH priority (see order-management/refresh/route.ts) so it
  // never queues behind the cron's LOW-priority background reconcile of the
  // same endpoint. Reloads from the DB afterward to pick up what it wrote.
  const doRefresh = useCallback(async () => {
    if (!dateFrom || !dateTo) return;
    setRefreshing(true); setRowsWarn("");
    try {
      const r = await fetch(`/api/shipmozo/order-management/refresh?${new URLSearchParams({ dateFrom, dateTo }).toString()}`, { method: "POST" });
      const d = await r.json();
      if (!d.ok) setRowsWarn(`Live refresh failed (${d.error ?? "unknown error"}) — showing last-synced data.`);
      else if (d.unmatched?.length) setRowsWarn(`${d.unmatched.length} pickup-pending order(s) from the panel have no local record: ${d.unmatched.join(", ")}.`);
    } catch {
      setRowsWarn("Live refresh failed — showing last-synced data.");
    }
    await loadRows();
    setRefreshing(false);
  }, [dateFrom, dateTo, loadRows]);

  const patchRow = (id: number, patch: Partial<ManagedOrderRow>) => setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const inWarehouse = (r: ManagedOrderRow) => warehouseFilter === "all" || (warehouseFilter === "none" ? !r.warehouseId : r.warehouseId === warehouseFilter);
  const warehouseOptions = (() => {
    const m = new Map<string, { label: string; count: number }>();
    for (const r of rows) {
      if (r.labelPrinted) continue; // count what still needs printing
      const key = r.warehouseId ?? "none";
      const cur = m.get(key) ?? { label: r.warehouseName ?? "Warehouse not known yet", count: 0 };
      cur.count++;
      m.set(key, cur);
    }
    if (warehouseFilter !== "all" && !m.has(warehouseFilter)) {
      const r = rows.find((x) => (x.warehouseId ?? "none") === warehouseFilter);
      m.set(warehouseFilter, { label: r?.warehouseName ?? (warehouseFilter === "none" ? "Warehouse not known yet" : `Warehouse ${warehouseFilter}`), count: 0 });
    }
    return [...m.entries()].sort((a, b) => b[1].count - a[1].count);
  })();
  const warehouseRows = rows.filter(inWarehouse);
  const notPrintedCount = warehouseRows.filter((r) => !r.labelPrinted).length;
  const printedCount = warehouseRows.length - notPrintedCount;
  const visibleRows = warehouseRows.filter((r) => (printFilter === "not_printed" ? !r.labelPrinted : printFilter === "printed" ? r.labelPrinted : true));
  // Picking a warehouse re-selects its not-printed orders only, so nothing
  // from another warehouse can stay ticked out of sight.
  const setWarehouseFilter = (v: string) => {
    setWarehouseFilterState(v);
    try { localStorage.setItem(WAREHOUSE_FILTER_KEY, v); } catch {}
    const match = (r: ManagedOrderRow) => v === "all" || (v === "none" ? !r.warehouseId : r.warehouseId === v);
    setSelectedIds(new Set(rows.filter((r) => match(r) && !r.labelPrinted).map((r) => r.id)));
  };

  const toggleRow = (id: number) => setSelectedIds((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  // Operates on the currently-visible (filtered) rows only, not the full set.
  const toggleAll = () => setSelectedIds((prev) => {
    const allVisibleSelected = visibleRows.length > 0 && visibleRows.every((r) => prev.has(r.id));
    const next = new Set(prev);
    if (allVisibleSelected) visibleRows.forEach((r) => next.delete(r.id));
    else visibleRows.forEach((r) => next.add(r.id));
    return next;
  });

  // Only orders of the chosen warehouse ever go to labels/manifest.
  const selectedRows = warehouseRows.filter((r) => selectedIds.has(r.id));
  const selectedOrderNames = selectedRows.map((r) => r.shopifyOrderName).filter((n): n is string => Boolean(n));
  const selectedShipmentIds = selectedRows.map((r) => r.id);
  const nothingSelected = selectedRows.length === 0;

  const loadSummary = useCallback(async () => {
    if (!dateFrom || !dateTo) return; // shared range not resolved yet (first paint) — wait rather than double-fetch
    setLoadingSummary(true); setErr("");
    try {
      const r = await fetch(`/api/shipmozo/print-labels?${new URLSearchParams({ dateFrom, dateTo }).toString()}`);
      const d = await r.json();
      if (!d.ok) setErr(d.error ?? "Failed to load summary");
      else setSummary({ total: d.total, products: d.products, noId: d.noId ?? [] });
    } catch {
      setErr("Failed to load summary");
    }
    setLoadingSummary(false);
  }, [dateFrom, dateTo]);
  useEffect(() => { loadSummary(); }, [loadSummary]);

  const generate = async () => {
    if (nothingSelected) return;
    setGenerating(true); setErr(""); setResult(null); setProgress({ done: 0, total: selectedOrderNames.length });
    try {
      const res = await fetch("/api/shipmozo/print-labels", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dateFrom, dateTo, orderNames: selectedOrderNames }) });
      if (!res.body) throw new Error("No stream");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          if (!line.trim()) continue;
          const evt = JSON.parse(line);
          if (evt.type === "progress") setProgress({ done: evt.done, total: evt.total });
          else if (evt.type === "error") setErr(evt.error ?? "Generation failed");
          else if (evt.type === "done") {
            if (evt.pdfBase64) {
              const blob = base64ToBlob(evt.pdfBase64, "application/pdf");
              const pdfUrl = URL.createObjectURL(blob);
              setResult({ total: evt.total, labelCount: evt.labelCount ?? 0, products: evt.products, noId: evt.noId ?? [], failed: evt.failed ?? [], sequence: evt.sequence, pdfUrl });
              // Server already marked labelPrintedAt for whatever succeeded
              // — reload so the table/filter/selection reflect it immediately
              // (no stale "Not printed" rows for orders that just got labeled).
              loadRows();
            } else {
              setErr("No pickup-pending orders to print");
            }
          }
        }
      }
    } catch (e) {
      setErr(`Generation failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    setGenerating(false);
  };

  const generateManifestBulk = async () => {
    if (nothingSelected) return;
    setManifestBulkBusy(true); setManifestBulkMsg(null);
    try {
      const r = await fetch("/api/shipmozo/order-management/manifest-bulk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ shipmentIds: selectedShipmentIds }) });
      const d = await r.json();
      if (!d.ok) {
        setManifestBulkMsg({ kind: "err", text: `Manifest failed: ${d.error ?? "unknown error"}` });
      } else {
        if (d.url) window.open(d.url, "_blank");
        let text = d.url
          ? `Manifest generated for ${d.count ?? selectedShipmentIds.length} order(s).`
          : `Manifest call succeeded for ${d.count ?? selectedShipmentIds.length} order(s) but returned no document URL — check server logs for the raw response shape.`;
        if (d.failed?.length) text += ` ${d.failed.length} order(s) skipped (no internal id): ${d.failed.map((f: { order: string | null }) => f.order ?? "?").join(", ")}.`;
        setManifestBulkMsg({ kind: d.failed?.length ? "err" : "ok", text });
      }
    } catch (e) {
      setManifestBulkMsg({ kind: "err", text: e instanceof Error ? e.message : "Manifest request failed" });
    }
    setManifestBulkBusy(false);
  };

  return (
    <>
      <div style={{ background: "#f1eeff", border: `1px solid #d6dbe6`, borderRadius: "8px", padding: "10px 14px", marginBottom: "14px", fontSize: "12px", color: "#7c3aed" }}>
Pickup-pending list is pulled live from the panel and reconciled into our DB on every load/Refresh — no cron wait for a just-shipped order to show up. Labels are grouped by product so same items print together for easy packing, and the pick list is appended as the last page(s) of the same PDF (one combined download — no separate Excel export). &quot;Not printed&quot; is the default view — Generate Labels only prints what hasn&apos;t been printed yet; printed orders are tracked so re-running never reprints them (a re-book under a new AWB is treated as not-printed again automatically).
      </div>

      {err && <Note kind="err">{err}</Note>}

      <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", padding: "18px", marginBottom: "18px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
          <span style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>Pickup-Pending Orders</span>
          <button onClick={loadSummary} disabled={loadingSummary || generating} style={btn(!loadingSummary && !generating)}>{loadingSummary ? "Loading…" : "Refresh"}</button>
        </div>
        {loadingSummary ? (
          <div style={{ padding: "20px", textAlign: "center", color: C.faint }}>Loading from panel…</div>
        ) : !summary || summary.total === 0 ? (
          <div style={{ padding: "20px", textAlign: "center", color: C.faint }}>No pickup-pending orders right now.</div>
        ) : (
          <>
            <div style={{ fontSize: "24px", fontWeight: 700, color: C.ink, marginBottom: "10px" }}>{summary.total} orders</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "14px" }}>
              {summary.products.map((p) => (
                <span key={p.name} style={{ fontSize: "12px", padding: "5px 10px", borderRadius: "8px", background: "rgba(74, 84, 225,0.12)", color: "#4a54e1", border: `1px solid ${C.border}` }}>
                  {p.name} ×{p.count}
                </span>
              ))}
            </div>
            {summary.noId.length > 0 && (
              <div style={{ fontSize: "11px", color: C.faint, marginBottom: "10px" }}>{summary.noId.length} order(s) have no printable id — will be skipped.</div>
            )}
            <div style={{ fontSize: "11px", color: C.faint }}>Live count from the panel — the buttons below act on the checked selection in Order Management, not this figure.</div>
          </>
        )}
      </div>

      <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", padding: "18px", marginBottom: "18px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px", flexWrap: "wrap", gap: "8px" }}>
          <span style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>Bulk Actions — {rowsLoading ? "…" : `${selectedRows.length} of ${warehouseRows.length} selected`}</span>
          <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", color: C.dim }}>
            Ship from
            <select
              value={warehouseFilter}
              onChange={(e) => setWarehouseFilter(e.target.value)}
              disabled={generating || manifestBulkBusy}
              style={{ padding: "6px 10px", borderRadius: "8px", border: `1px solid ${C.fieldBorder}`, background: C.field, color: C.ink, fontSize: "12px" }}
            >
              <option value="all">All warehouses ({rows.filter((r) => !r.labelPrinted).length} to print)</option>
              {warehouseOptions.map(([id, o]) => (
                <option key={id} value={id}>{o.label} ({o.count} to print)</option>
              ))}
            </select>
          </label>
        </div>
        {rowsErr && <Note kind="err">{rowsErr}</Note>}
        {manifestBulkMsg && <Note kind={manifestBulkMsg.kind}>{manifestBulkMsg.text}</Note>}
        {!rowsLoading && rows.length > 0 && nothingSelected && (
          <div style={{ fontSize: "11px", color: "#b45309", marginBottom: "10px" }}>Select at least one order below to generate labels, pick list, or manifest.</div>
        )}
        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
          <button onClick={generate} disabled={generating || nothingSelected} style={btn(!generating && !nothingSelected)}>
            {generating
              ? (progress ? `Fetching labels… (${progress.done}/${progress.total})` : "Starting…")
              : printFilter === "not_printed" ? `Generate Labels (Not Printed) (${selectedRows.length})` : `Generate Labels (${selectedRows.length})`}
          </button>
          <button onClick={generateManifestBulk} disabled={manifestBulkBusy || nothingSelected} style={btn(!manifestBulkBusy && !nothingSelected)}>
            {manifestBulkBusy ? "Generating…" : `Generate Manifest (${selectedRows.length})`}
          </button>
        </div>
      </div>

      {result && result.labelCount < result.total && (
        <div style={{ background: "rgba(220, 47, 74,0.08)", border: "1px solid #dc2f4a", borderRadius: "12px", padding: "14px 18px", marginBottom: "14px" }}>
          <div style={{ fontSize: "13px", fontWeight: 700, color: "#dc2f4a" }}>
            ⚠ {result.total - result.labelCount} order{result.total - result.labelCount > 1 ? "s" : ""} in the pick list {result.total - result.labelCount > 1 ? "have" : "has"} no label in this PDF ({result.labelCount} of {result.total})
          </div>
          <div style={{ fontSize: "11px", color: "#4a5670", marginTop: "4px" }}>
            See &quot;Skipped&quot;/&quot;Batch failed&quot; below for exactly which order(s) and why — never assume the PDF is complete without checking this.
          </div>
        </div>
      )}

      {result && (
        <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", padding: "18px" }}>
          <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink, marginBottom: "10px" }}>
            {result.labelCount} of {result.total} labels across {result.products.length} products
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "10px" }}>
            {result.products.map((p) => (
              <span key={p.name} style={{ fontSize: "12px", padding: "5px 10px", borderRadius: "8px", background: "rgba(15, 153, 96,0.12)", color: "#0f9960", border: `1px solid ${C.border}` }}>
                {p.name}: {p.count}
              </span>
            ))}
          </div>
          {result.sequence && (
            <div style={{ fontSize: "11px", color: C.faint, marginBottom: "14px" }}>Verified page sequence: {result.sequence}</div>
          )}
          <a href={result.pdfUrl} download="pickup-pending-thermal-labels.pdf" style={{ ...btn(true), display: "inline-block", textDecoration: "none" }}>
            Download / Print PDF
          </a>
          {result.noId.length > 0 && (
            <div style={{ marginTop: "14px" }}>
              <div style={{ fontSize: "12px", fontWeight: 600, color: C.faint, marginBottom: "6px" }}>Skipped — no printable id ({result.noId.length}):</div>
              <div style={{ fontSize: "11px", color: C.faint }}>
                {result.noId.map((s, i) => (
                  <div key={i}>{s.order ?? "?"} — {s.reason}</div>
                ))}
              </div>
            </div>
          )}
          {result.failed.length > 0 && (
            <div style={{ marginTop: "14px" }}>
              <div style={{ fontSize: "12px", fontWeight: 600, color: "#b45309", marginBottom: "6px" }}>Batch failed — not in PDF ({result.failed.length}):</div>
              <div style={{ fontSize: "11px", color: C.faint }}>
                {result.failed.map((s, i) => (
                  <div key={i}>{s.order ?? "?"} — {s.reason}</div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <OrderManagementSection
        rows={visibleRows}
        totalRows={warehouseRows.length}
        loading={rowsLoading}
        err={rowsErr}
        warn={rowsWarn}
        onRefresh={doRefresh}
        refreshing={refreshing}
        lastSyncedAt={lastSyncedAt}
        patchRow={patchRow}
        selectedIds={new Set(selectedRows.map((r) => r.id))}
        onToggleRow={toggleRow}
        onToggleAll={toggleAll}
        printFilter={printFilter}
        onPrintFilterChange={setPrintFilter}
        notPrintedCount={notPrintedCount}
        printedCount={printedCount}
      />
    </>
  );
}

/* ──────────────────── Order Management (Print Labels tab) ──────────────────── */

interface ManagedOrderRow {
  id: number;
  orderId: string | null;
  shopifyOrderName: string | null;
  customerName: string | null;
  lineItems: { title: string; quantity: number }[] | null;
  awbNumber: string | null;
  courier: string | null;
  status: string;
  paymentType: string | null;
  shippingCost: number | null;
  codAmount: number | null;
  orderTags: string[];
  shimozoInternalId: number | null;
  orderDate: string | null;
  labelPrinted: boolean; // AWB-aware: false again after a re-book even if labelPrintedAt is still set server-side
  labelPrintedAt: string | null;
  warehouseId: string | null; // pickup warehouse (Shipmozo id), from the pickup-pending reconcile
  warehouseName: string | null;
}

interface InvoiceProduct { id: number | string; name?: string; hsn?: string; gst?: string }

const MANAGED_STATUS_LABELS: Record<string, string> = {
  pickup_scheduled: "Pickup Scheduled",
  picked_up: "Picked Up",
  in_transit: "In Transit",
  out_for_delivery: "Out for Delivery",
  delivered: "Delivered",
  rto: "RTO",
  undelivered: "NDR",
  cancelled: "Cancelled",
};

function itemsLabel(items: { title: string; quantity: number }[] | null): string {
  if (!items || items.length === 0) return "—";
  return items.map((i) => `${i.title} ×${i.quantity}`).join(", ");
}

function OrderManagementSection({
  rows, totalRows, loading, err, warn, onRefresh, refreshing, lastSyncedAt, patchRow, selectedIds, onToggleRow, onToggleAll,
  printFilter, onPrintFilterChange, notPrintedCount, printedCount,
}: {
  rows: ManagedOrderRow[]; // already filtered by printFilter (visibleRows) — parent owns the filtering
  totalRows: number;
  loading: boolean;
  err: string;
  warn: string;
  onRefresh: () => void;
  refreshing: boolean;
  lastSyncedAt: string | null;
  patchRow: (id: number, patch: Partial<ManagedOrderRow>) => void;
  selectedIds: Set<number>;
  onToggleRow: (id: number) => void;
  onToggleAll: () => void;
  printFilter: "not_printed" | "printed" | "all";
  onPrintFilterChange: (f: "not_printed" | "printed" | "all") => void;
  notPrintedCount: number;
  printedCount: number;
}) {
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [openMenuId, setOpenMenuId] = useState<number | null>(null);
  const [busyAction, setBusyAction] = useState<Record<number, string | null>>({});

  const [invoiceModal, setInvoiceModal] = useState<{ shipmentId: number; internalId: number; products: InvoiceProduct[]; busy: boolean; err: string } | null>(null);
  const [tagsModal, setTagsModal] = useState<{
    shipmentId: number; available: { id: string; name: string }[]; selected: Set<string>; unresolved: string[]; busy: boolean; err: string;
  } | null>(null);

  const setRowBusy = (id: number, action: string | null) => setBusyAction((prev) => ({ ...prev, [id]: action }));

  const doManifest = async (row: ManagedOrderRow) => {
    setOpenMenuId(null);
    setRowBusy(row.id, "manifest");
    setMsg(null);
    try {
      const r = await fetch("/api/shipmozo/order-management/manifest", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ shipmentId: row.id }) });
      const d = await r.json();
      if (!d.ok) setMsg({ kind: "err", text: `Manifest failed for ${row.shopifyOrderName ?? row.id}: ${d.error ?? d.message ?? "unknown error"}` });
      else if (d.url) { window.open(d.url, "_blank"); setMsg({ kind: "ok", text: `Manifest generated for ${row.shopifyOrderName ?? row.id}` }); }
      else setMsg({ kind: "ok", text: `Manifest call succeeded but returned no document URL — check server logs for the raw response shape.` });
    } catch (e) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Manifest request failed" });
    }
    setRowBusy(row.id, null);
  };

  const doLabel = async (row: ManagedOrderRow) => {
    setOpenMenuId(null);
    if (!row.awbNumber) { setMsg({ kind: "err", text: `No AWB yet for ${row.shopifyOrderName ?? row.id} — can't fetch a label.` }); return; }
    setRowBusy(row.id, "label");
    setMsg(null);
    try {
      const r = await fetch("/api/shipmozo/order-management/label-invoice", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shipmentId: row.id }),
      });
      const d = await r.json();
      if (!d.ok || !d.pdfBase64) { setMsg({ kind: "err", text: d.error ?? "Label generation failed" }); }
      else {
        const blob = base64ToBlob(d.pdfBase64, "application/pdf");
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `label-${(row.shopifyOrderName ?? row.orderId ?? String(row.id)).replace("#", "")}.pdf`;
        a.click();
        URL.revokeObjectURL(url);
        setMsg({ kind: "ok", text: `Label downloaded for ${row.shopifyOrderName ?? row.id}` });
      }
    } catch (e) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Label request failed" });
    }
    setRowBusy(row.id, null);
  };

  const openInvoice = async (row: ManagedOrderRow) => {
    setOpenMenuId(null);
    setRowBusy(row.id, "invoice");
    setMsg(null);
    try {
      const r = await fetch("/api/shipmozo/order-management/invoice-products", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ shipmentId: row.id }) });
      const d = await r.json();
      if (!d.ok) { setMsg({ kind: "err", text: `Couldn't load products for invoice: ${d.error ?? d.message ?? "unknown error"}` }); }
      else setInvoiceModal({ shipmentId: row.id, internalId: d.internalId, products: d.products.length ? d.products : [{ id: 0, name: "(no products returned — check server logs)", hsn: "", gst: "3" }], busy: false, err: "" });
    } catch (e) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Invoice products request failed" });
    }
    setRowBusy(row.id, null);
  };

  const submitInvoice = async () => {
    if (!invoiceModal) return;
    setInvoiceModal({ ...invoiceModal, busy: true, err: "" });
    try {
      const r = await fetch("/api/shipmozo/order-management/invoice", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ internalId: invoiceModal.internalId, products: invoiceModal.products.map((p) => ({ id: p.id, hsn: p.hsn ?? "", gst: p.gst ?? "3" })) }),
      });
      const d = await r.json();
      if (!d.ok) { setInvoiceModal({ ...invoiceModal, busy: false, err: d.error ?? d.message ?? "Invoice generation failed" }); return; }
      if (d.url) window.open(d.url, "_blank");
      setMsg({ kind: "ok", text: d.url ? "Invoice generated." : "Invoice call succeeded but returned no document URL — check server logs for the raw response shape." });
      setInvoiceModal(null);
    } catch (e) {
      setInvoiceModal({ ...invoiceModal, busy: false, err: e instanceof Error ? e.message : "Invoice request failed" });
    }
  };

  const openTags = async (row: ManagedOrderRow) => {
    setOpenMenuId(null);
    setRowBusy(row.id, "tags");
    setMsg(null);
    try {
      const r = await fetch(`/api/shipmozo/order-management/tags?shipmentId=${row.id}`);
      const d = await r.json();
      if (!d.ok) { setMsg({ kind: "err", text: `Couldn't load tags: ${d.error ?? "unknown error"}` }); }
      else setTagsModal({ shipmentId: row.id, available: d.availableTags, selected: new Set<string>(d.currentTagIds), unresolved: d.unresolvedNames ?? [], busy: false, err: "" });
    } catch (e) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Tags request failed" });
    }
    setRowBusy(row.id, null);
  };

  const saveTags = async () => {
    if (!tagsModal) return;
    setTagsModal({ ...tagsModal, busy: true, err: "" });
    const tagIds = [...tagsModal.selected];
    const tagNames = tagsModal.available.filter((t) => tagsModal.selected.has(t.id)).map((t) => t.name);
    try {
      const r = await fetch("/api/shipmozo/order-management/tags", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shipmentId: tagsModal.shipmentId, tagIds, tagNames }),
      });
      const d = await r.json();
      if (!d.ok) { setTagsModal({ ...tagsModal, busy: false, err: d.error ?? d.message ?? "Save failed" }); return; }
      patchRow(tagsModal.shipmentId, { orderTags: tagNames });
      setMsg({ kind: "ok", text: "Tags updated." });
      setTagsModal(null);
    } catch (e) {
      setTagsModal({ ...tagsModal, busy: false, err: e instanceof Error ? e.message : "Save failed" });
    }
  };

  const doCancel = async (row: ManagedOrderRow, cancelChannelOrder: boolean) => {
    setOpenMenuId(null);
    const wording = cancelChannelOrder
      ? `Cancel Order — cancels the Shimozo shipment AND the Shopify order for ${row.shopifyOrderName ?? row.id}. This can't be undone. Continue?`
      : `Cancel Shipment — cancels the Shimozo shipment only (Shopify order stays live) for ${row.shopifyOrderName ?? row.id}. This can't be undone. Continue?`;
    if (!window.confirm(wording)) return;
    setRowBusy(row.id, cancelChannelOrder ? "cancel-order" : "cancel-shipment");
    setMsg(null);
    try {
      const r = await fetch("/api/shipmozo/shipments/cancel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ shipmentId: row.id, cancelChannelOrder }) });
      const d = await r.json();
      if (!d.ok) { setMsg({ kind: "err", text: `Cancel failed for ${row.shopifyOrderName ?? row.id}: ${d.error ?? "unknown error"}` }); }
      else { patchRow(row.id, { status: d.status }); setMsg({ kind: "ok", text: `${cancelChannelOrder ? "Order" : "Shipment"} cancelled for ${row.shopifyOrderName ?? row.id}.` }); }
    } catch (e) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Cancel request failed" });
    }
    setRowBusy(row.id, null);
  };

  const doClearPrintState = async (row: ManagedOrderRow) => {
    setOpenMenuId(null);
    setRowBusy(row.id, "clear-print");
    setMsg(null);
    try {
      const r = await fetch("/api/shipmozo/order-management/clear-print-state", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ shipmentId: row.id }) });
      const d = await r.json();
      if (!d.ok) { setMsg({ kind: "err", text: `Couldn't clear print state: ${d.error ?? "unknown error"}` }); }
      else { patchRow(row.id, { labelPrinted: false, labelPrintedAt: null }); setMsg({ kind: "ok", text: `${row.shopifyOrderName ?? row.id} marked Not Printed.` }); }
    } catch (e) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Request failed" });
    }
    setRowBusy(row.id, null);
  };

  const menuBtnStyle: React.CSSProperties = { width: "100%", textAlign: "left", padding: "7px 12px", background: "none", border: "none", cursor: "pointer", fontSize: "12px", color: C.ink, whiteSpace: "nowrap" };
  const filterTabStyle = (active: boolean): React.CSSProperties => ({
    padding: "5px 12px", borderRadius: "7px", fontSize: "11px", fontWeight: 600, cursor: "pointer",
    border: `1px solid ${active ? "#4a54e1" : C.border}`, background: active ? "rgba(74, 84, 225,0.12)" : "transparent", color: active ? "#4a54e1" : C.faint,
  });

  return (
    <div style={{ marginTop: "24px" }}>
      <div style={{ background: "#f1eeff", border: `1px solid #d6dbe6`, borderRadius: "8px", padding: "10px 14px", marginBottom: "14px", fontSize: "12px", color: "#7c3aed" }}>
        Order management — pickup-scheduled orders for this date range, with the same per-order actions as Shimozo&apos;s own pickup/manifest section. This list reads from the database (kept fresh by a background sync every ~5min) — it does not call the panel on page load. Click Refresh for a live pull right now. Per-order actions below still hit the panel directly and refresh only the affected row.
      </div>
      {msg && <Note kind={msg.kind}>{msg.text}</Note>}
      {err && <Note kind="err">{err}</Note>}
      {warn && <Note kind="warn">{warn}</Note>}
      <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", overflow: "hidden" }}>
        <div style={{ padding: "14px 18px", borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
            <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>Order Management ({rows.length} of {totalRows}) — {selectedIds.size} selected</div>
            <div style={{ display: "flex", gap: "6px" }}>
              <span style={filterTabStyle(printFilter === "not_printed")} onClick={() => onPrintFilterChange("not_printed")}>Not Printed ({notPrintedCount})</span>
              <span style={filterTabStyle(printFilter === "printed")} onClick={() => onPrintFilterChange("printed")}>Printed ({printedCount})</span>
              <span style={filterTabStyle(printFilter === "all")} onClick={() => onPrintFilterChange("all")}>All ({totalRows})</span>
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <span style={{ fontSize: "11px", color: C.faint }}>Last synced {timeAgoLabel(lastSyncedAt)}</span>
            <button onClick={onRefresh} disabled={loading || refreshing} style={btn(!loading && !refreshing)}>{refreshing ? "Refreshing…" : "Refresh"}</button>
          </div>
        </div>
        {loading ? (
          <div style={{ padding: "28px", textAlign: "center", color: C.faint, fontSize: "12px" }}>Loading…</div>
        ) : rows.length === 0 ? (
          <div style={{ padding: "28px", textAlign: "center", color: C.faint, fontSize: "12px" }}>
            {totalRows === 0 ? "No pickup-scheduled orders in this range." : `No orders match the "${printFilter === "not_printed" ? "Not Printed" : "Printed"}" filter.`}
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={{ textAlign: "left", padding: "8px 12px", borderBottom: `1px solid ${C.border}` }}>
                    <input type="checkbox" checked={rows.length > 0 && rows.every((r) => selectedIds.has(r.id))} onChange={onToggleAll} />
                  </th>
                  {["Order", "Customer", "Items", "AWB", "Courier", "Type", "Cost", "Status", "Label", "Tags", "Action"].map((h) => (
                    <th key={h} style={{ textAlign: "left", padding: "8px 12px", fontSize: "11px", fontWeight: 600, color: C.faint, borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap" }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const busy = busyAction[row.id] ?? null;
                  return (
                    <tr key={row.id}>
                      <td style={{ padding: "8px 12px", borderBottom: `1px solid ${C.border}` }}>
                        <input type="checkbox" checked={selectedIds.has(row.id)} onChange={() => onToggleRow(row.id)} />
                      </td>
                      <td style={{ padding: "8px 12px", fontSize: "12px", color: C.ink, borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap" }}>{row.shopifyOrderName ?? row.orderId ?? row.id}</td>
                      <td style={{ padding: "8px 12px", fontSize: "12px", color: C.dim, borderBottom: `1px solid ${C.border}` }}>{row.customerName ?? "—"}</td>
                      <td style={{ padding: "8px 12px", fontSize: "12px", color: C.dim, borderBottom: `1px solid ${C.border}`, maxWidth: "220px" }}>{itemsLabel(row.lineItems)}</td>
                      <td style={{ padding: "8px 12px", fontSize: "12px", color: C.dim, borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap" }}>{row.awbNumber ?? "pending"}</td>
                      <td style={{ padding: "8px 12px", fontSize: "12px", color: C.dim, borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap" }}>{row.courier ?? "—"}</td>
                      <td style={{ padding: "8px 12px", fontSize: "12px", color: C.dim, borderBottom: `1px solid ${C.border}` }}>{paymentTypeLabel(row.paymentType, row.orderTags) ?? "—"}</td>
                      <td style={{ padding: "8px 12px", fontSize: "12px", color: C.dim, borderBottom: `1px solid ${C.border}` }}>{row.shippingCost != null ? inr(row.shippingCost) : "—"}</td>
                      <td style={{ padding: "8px 12px", fontSize: "12px", color: C.dim, borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap" }}>{MANAGED_STATUS_LABELS[row.status] ?? row.status}</td>
                      <td style={{ padding: "8px 12px", fontSize: "11px", borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap" }}>
                        {row.labelPrinted ? (
                          <span style={{ color: "#0f9960", fontWeight: 600 }}>Printed {row.labelPrintedAt ? new Date(row.labelPrintedAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short" }) : ""}</span>
                        ) : (
                          <span style={{ color: "#b45309", fontWeight: 600 }}>Not printed</span>
                        )}
                      </td>
                      <td style={{ padding: "8px 12px", borderBottom: `1px solid ${C.border}` }}><StatusTagCell tags={row.orderTags} /></td>
                      <td style={{ padding: "8px 12px", borderBottom: `1px solid ${C.border}`, position: "relative" }}>
                        <button onClick={() => setOpenMenuId(openMenuId === row.id ? null : row.id)} disabled={!!busy} style={btn(!busy)}>
                          {busy ? "Working…" : "Actions ▾"}
                        </button>
                        {openMenuId === row.id && (
                          <>
                            <div onClick={() => setOpenMenuId(null)} style={{ position: "fixed", inset: 0, zIndex: 40 }} />
                            <div style={{ position: "absolute", right: 0, top: "100%", marginTop: "4px", zIndex: 41, background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "8px", boxShadow: "0 4px 16px rgba(0,0,0,0.12)", minWidth: "180px", overflow: "hidden" }}>
                              <button style={menuBtnStyle} onClick={() => doManifest(row)}>Generate Manifest</button>
                              <button style={menuBtnStyle} onClick={() => doLabel(row)}>Label</button>
                              <button style={menuBtnStyle} onClick={() => openInvoice(row)}>Invoice</button>
                              <button style={menuBtnStyle} onClick={() => openTags(row)}>Add Order Tags</button>
                              {row.labelPrinted && (
                                <button style={menuBtnStyle} onClick={() => doClearPrintState(row)}>Mark as Not Printed</button>
                              )}
                              <div style={{ borderTop: `1px solid ${C.border}` }} />
                              <button style={{ ...menuBtnStyle, color: "#b45309" }} onClick={() => doCancel(row, false)}>Cancel Shipment</button>
                              <button style={{ ...menuBtnStyle, color: "#dc2f4a" }} onClick={() => doCancel(row, true)}>Cancel Order</button>
                            </div>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>


      {invoiceModal && (
        <div onClick={() => !invoiceModal.busy && setInvoiceModal(null)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, padding: "20px" }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "12px", padding: "20px 24px", width: "560px", maxWidth: "95vw", maxHeight: "85vh", display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
              <div style={{ fontSize: "14px", fontWeight: 600, color: C.ink }}>Invoice — HSN &amp; GST</div>
              <button onClick={() => setInvoiceModal(null)} style={{ background: "none", border: "none", cursor: "pointer", fontSize: "16px", color: C.faint }}>×</button>
            </div>
            {invoiceModal.err && <Note kind="err">{invoiceModal.err}</Note>}
            <div style={{ overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: "10px" }}>
              {invoiceModal.products.map((p, i) => (
                <div key={String(p.id) + i} style={{ display: "flex", gap: "8px", alignItems: "center", border: `1px solid ${C.border}`, borderRadius: "8px", padding: "8px 10px" }}>
                  <span style={{ fontSize: "12px", color: C.ink, flex: 1 }}>{p.name || `Product ${p.id}`}</span>
                  <label style={{ fontSize: "11px", color: C.faint }}>
                    HSN
                    <input
                      value={p.hsn ?? ""}
                      onChange={(e) => setInvoiceModal({ ...invoiceModal, products: invoiceModal.products.map((x, xi) => (xi === i ? { ...x, hsn: e.target.value } : x)) })}
                      style={{ ...inputStyle, width: "90px", marginLeft: "6px" }}
                    />
                  </label>
                  <label style={{ fontSize: "11px", color: C.faint }}>
                    GST %
                    <input
                      value={p.gst ?? "3"}
                      onChange={(e) => setInvoiceModal({ ...invoiceModal, products: invoiceModal.products.map((x, xi) => (xi === i ? { ...x, gst: e.target.value } : x)) })}
                      style={{ ...inputStyle, width: "60px", marginLeft: "6px" }}
                    />
                  </label>
                </div>
              ))}
            </div>
            <div style={{ marginTop: "14px" }}>
              <button onClick={submitInvoice} disabled={invoiceModal.busy} style={btn(!invoiceModal.busy)}>{invoiceModal.busy ? "Generating…" : "Get Invoice"}</button>
            </div>
          </div>
        </div>
      )}

      {tagsModal && (
        <div onClick={() => !tagsModal.busy && setTagsModal(null)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, padding: "20px" }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "12px", padding: "20px 24px", width: "460px", maxWidth: "95vw", maxHeight: "85vh", display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
              <div style={{ fontSize: "14px", fontWeight: 600, color: C.ink }}>Order Tags</div>
              <button onClick={() => setTagsModal(null)} style={{ background: "none", border: "none", cursor: "pointer", fontSize: "16px", color: C.faint }}>×</button>
            </div>
            {tagsModal.err && <Note kind="err">{tagsModal.err}</Note>}
            {tagsModal.unresolved.length > 0 && (
              <Note kind="warn">Existing tag(s) not found in the panel&apos;s tag list, will be dropped on save: {tagsModal.unresolved.join(", ")}</Note>
            )}
            <div style={{ overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: "4px" }}>
              {tagsModal.available.length === 0 ? (
                <div style={{ fontSize: "12px", color: C.faint, padding: "10px 0" }}>No tags returned by the panel.</div>
              ) : (
                tagsModal.available.map((t) => (
                  <label key={t.id} style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", color: C.ink, padding: "4px 2px", cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={tagsModal.selected.has(t.id)}
                      onChange={(e) => {
                        const next = new Set(tagsModal.selected);
                        if (e.target.checked) next.add(t.id); else next.delete(t.id);
                        setTagsModal({ ...tagsModal, selected: next });
                      }}
                    />
                    {t.name}
                  </label>
                ))
              )}
            </div>
            <div style={{ marginTop: "14px" }}>
              <button onClick={saveTags} disabled={tagsModal.busy} style={btn(!tagsModal.busy)}>{tagsModal.busy ? "Saving…" : "Save"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────── Report ─────────────────────────── */
// Entirely local-DB aggregation (see app/api/shipmozo/report/route.ts) — no
// Shimozo/webparex API calls, no per-row client-side computation. The route
// does the GROUP BY work server-side and returns already-aggregated numbers.

const DONUT_COLORS: Record<string, string> = {
  Delivered: "#0f9960",
  "In Transit": "#2563eb",
  "Out for Delivery": "#4a54e1",
  "Pickup Scheduled": "#7c3aed",
  "Picked Up": "#b45309",
  "New Order": "#4a5670",
  Pending: "#8a94aa",
  Cancelled: "#dc2f4a",
  NDR: "#b45309",
  "RTO Delivered": "#dc2f4a",
  "RTO In-Transit": "#b45309",
};

interface ReportSummary { totalShipments: number; deliveredCount: number; deliveredPct: number; rtoCount: number; rtoPct: number; ndrCount: number; orphanRtoCount: number; }
interface DonutSlice { label: string; count: number; pct: number; }
// District-level rollup ("Top Cities") — place is a district name or
// "Unknown" for pincodes with no match in the Pincode reference table.
interface CityAgg { place: string; total: number; delivered: number; rto: number; rate?: number; state: string | null; }
interface CourierAgg {
  courier: string; shipped: number; delivered: number; rto: number; inTransit: number; other: number;
  deliveredPct: number; rtoPct: number; deliveryRate: number; rtoRate: number; lowVolume: boolean;
}
type Granularity = "daily" | "weekly" | "monthly";
interface CostTrendPoint { period: string; label: string; avgCost: number | null; count: number; }
interface OutcomeTrendPoint { period: string; label: string; delivered: number; rto: number; inTransit: number; other: number; total: number; rtoRatePct: number; }
interface DeliveryTimeTrendPoint { period: string; label: string; avgDays: number | null; count: number; }
interface ReportData {
  range: { start: string; end: string };
  granularity: Granularity;
  summary: ReportSummary;
  costMetrics: { avgCost: number | null; count: number; totalCost: number; trend: CostTrendPoint[] };
  deliveryTimeMetrics: { avgDays: number | null; count: number; excluded: number; trend: DeliveryTimeTrendPoint[] };
  outcomeTrend: OutcomeTrendPoint[];
  donut: DonutSlice[];
  couriers: { rows: CourierAgg[]; minVolume: number; bestCourier: string | null; worstCourier: string | null; unassignedCount: number };
  cities: { topDelivered: CityAgg[]; topRto: CityAgg[]; topRtoRate: CityAgg[]; minVolumeForRate: number; pincodesWithData: number; citiesWithData: number };
}

function CityRankCard({ title, sub, rows, valueKey, valueFormat }: {
  title: string; sub: string; rows: CityAgg[]; valueKey: "delivered" | "rto" | "rate"; valueFormat: (c: CityAgg) => string;
}) {
  const chartData = [...rows].reverse().map((c) => ({ name: c.place, value: valueKey === "rate" ? (c.rate ?? 0) * 100 : c[valueKey] }));
  return (
    <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", overflow: "hidden" }}>
      <div style={{ padding: "14px 18px", borderBottom: `1px solid ${C.border}` }}>
        <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>{title}</div>
        <div style={{ fontSize: "11px", color: C.faint, marginTop: "2px" }}>{sub}</div>
      </div>
      {rows.length === 0 ? (
        <div style={{ padding: "28px", textAlign: "center", color: C.faint, fontSize: "12px" }}>No data for this range.</div>
      ) : (
        <div style={{ padding: "12px 16px" }}>
          <ResponsiveContainer width="100%" height={Math.max(160, rows.length * 30)}>
            <BarChart data={chartData} layout="vertical" margin={{ top: 4, right: 30, bottom: 4, left: 4 }}>
              <CartesianGrid stroke="#eef0f5" horizontal={false} />
              <XAxis type="number" tick={{ fontSize: 10, fill: C.faint }} tickLine={false} axisLine={false} />
              <YAxis type="category" dataKey="name" tick={{ fontSize: 11, fill: C.dim }} tickLine={false} axisLine={false} width={140} />
              <RTooltip
                contentStyle={{ background: "#ffffff", border: `1px solid ${C.fieldBorder}`, borderRadius: "8px", fontSize: "12px" }}
                formatter={(v) => [valueKey === "rate" ? `${Number(v).toFixed(1)}%` : Number(v), valueKey === "delivered" ? "Delivered" : valueKey === "rto" ? "RTO" : "RTO Rate"]}
              />
              <Bar dataKey="value" radius={[0, 4, 4, 0]} fill={valueKey === "delivered" ? "#0f9960" : "#dc2f4a"} />
            </BarChart>
          </ResponsiveContainer>
          <div style={{ display: "flex", flexDirection: "column", gap: "2px", marginTop: "8px" }}>
            {rows.map((c, i) => (
              <div key={c.place} style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", color: C.faint, padding: "2px 4px" }}>
                <span>#{i + 1} {c.place}{c.state ? `, ${c.state}` : ""}</span>
                <span style={{ color: C.dim }}>{valueFormat(c)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

type CourierSortKey = "shipped" | "deliveryRate" | "rtoRate";

function CourierPerformanceTable({ data }: { data: ReportData["couriers"] }) {
  const [sortKey, setSortKey] = useState<CourierSortKey>("shipped");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  const toggleSort = (key: CourierSortKey) => {
    if (key === sortKey) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortKey(key); setSortDir(key === "rtoRate" ? "asc" : "desc"); }
  };

  const rows = [...data.rows].sort((a, b) => {
    const diff = a[sortKey] - b[sortKey];
    return sortDir === "asc" ? diff : -diff;
  });

  const headerCell = (label: string, key: CourierSortKey | null, align: "left" | "right" = "right") => (
    <th
      onClick={key ? () => toggleSort(key) : undefined}
      style={{
        textAlign: align, padding: "8px 12px", fontSize: "11px", fontWeight: 600, color: C.faint,
        borderBottom: `1px solid ${C.border}`, cursor: key ? "pointer" : "default", userSelect: "none", whiteSpace: "nowrap",
      }}
    >
      {label}{key && sortKey === key ? (sortDir === "asc" ? " ▲" : " ▼") : ""}
    </th>
  );

  return (
    <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", overflow: "hidden", marginBottom: "18px" }}>
      <div style={{ padding: "14px 18px", borderBottom: `1px solid ${C.border}` }}>
        <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>Courier Performance</div>
        <div style={{ fontSize: "11px", color: C.faint, marginTop: "2px" }}>
          Delivered vs RTO across ALL shipment data (not just NDR failures) for the selected range. Ranked by rate, not raw count — min {data.minVolume} shipments to qualify for best/worst.
          {data.unassignedCount > 0 ? ` ${data.unassignedCount} order(s) in range have no courier assigned yet — excluded.` : ""}
        </div>
      </div>
      {rows.length === 0 ? (
        <div style={{ padding: "28px", textAlign: "center", color: C.faint, fontSize: "12px" }}>No courier data for this range.</div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                {headerCell("Courier", null, "left")}
                {headerCell("Shipped", "shipped")}
                {headerCell("Delivered", null)}
                {headerCell("RTO", null)}
                {headerCell("In Transit", null)}
                {headerCell("RTO Rate", "rtoRate")}
                {headerCell("Delivery Rate", "deliveryRate")}
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const isBest = c.courier === data.bestCourier;
                const isWorst = c.courier === data.worstCourier;
                return (
                  <tr key={c.courier} style={{ background: isBest ? "rgba(5,150,105,0.06)" : isWorst ? "rgba(220,38,38,0.06)" : undefined }}>
                    <td style={{ padding: "8px 12px", fontSize: "12px", color: C.ink, borderBottom: `1px solid ${C.border}` }}>
                      {c.courier}
                      {isBest && <span style={{ marginLeft: "6px", fontSize: "10px", fontWeight: 600, color: "#0f9960" }}>★ Best</span>}
                      {isWorst && <span style={{ marginLeft: "6px", fontSize: "10px", fontWeight: 600, color: "#dc2f4a" }}>Worst</span>}
                      {c.lowVolume && <span style={{ marginLeft: "6px", fontSize: "10px", color: C.faint }}>(low volume)</span>}
                    </td>
                    <td style={{ padding: "8px 12px", fontSize: "12px", color: C.dim, textAlign: "right", borderBottom: `1px solid ${C.border}` }}>{c.shipped}</td>
                    <td style={{ padding: "8px 12px", fontSize: "12px", color: "#0f9960", textAlign: "right", borderBottom: `1px solid ${C.border}` }}>{c.delivered} ({c.deliveredPct.toFixed(1)}%)</td>
                    <td style={{ padding: "8px 12px", fontSize: "12px", color: "#dc2f4a", textAlign: "right", borderBottom: `1px solid ${C.border}` }}>{c.rto} ({c.rtoPct.toFixed(1)}%)</td>
                    <td style={{ padding: "8px 12px", fontSize: "12px", color: C.dim, textAlign: "right", borderBottom: `1px solid ${C.border}` }}>{c.inTransit + c.other}</td>
                    <td style={{ padding: "8px 12px", fontSize: "12px", fontWeight: 600, color: "#dc2f4a", textAlign: "right", borderBottom: `1px solid ${C.border}` }}>{c.rtoRate.toFixed(1)}%</td>
                    <td style={{ padding: "8px 12px", fontSize: "12px", fontWeight: 600, color: "#0f9960", textAlign: "right", borderBottom: `1px solid ${C.border}` }}>{c.deliveryRate.toFixed(1)}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// Sensible default per range length — short ranges are unreadable at
// monthly granularity (1-2 bars), long ranges are unreadable at daily
// (hundreds of points). User can always override via GranularityToggle.
function defaultGranularity(startDate: string, endDate: string): Granularity {
  const days = (new Date(`${endDate}T00:00:00Z`).getTime() - new Date(`${startDate}T00:00:00Z`).getTime()) / 86400000;
  if (days <= 31) return "daily";
  if (days <= 180) return "weekly";
  return "monthly";
}

function GranularityToggle({ value, onChange }: { value: Granularity; onChange: (g: Granularity) => void }) {
  const opts: { key: Granularity; label: string }[] = [{ key: "daily", label: "Daily" }, { key: "weekly", label: "Weekly" }, { key: "monthly", label: "Monthly" }];
  return (
    <div style={{ display: "inline-flex", border: `1px solid ${C.fieldBorder}`, borderRadius: "8px", overflow: "hidden" }}>
      {opts.map((o) => (
        <button
          key={o.key}
          onClick={() => onChange(o.key)}
          style={{
            padding: "6px 14px", fontSize: "12px", fontWeight: 600, border: "none", cursor: "pointer",
            background: value === o.key ? C.accent : C.field, color: value === o.key ? "#ffffff" : C.dim,
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function CostTrendChart({ metrics }: { metrics: ReportData["costMetrics"] }) {
  const hasAny = metrics.trend.some((p) => p.avgCost !== null);
  return (
    <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", overflow: "hidden", marginBottom: "18px" }}>
      <div style={{ padding: "14px 18px", borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "10px" }}>
        <div>
          <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>Average Shipping Cost</div>
          <div style={{ fontSize: "11px", color: C.faint, marginTop: "2px" }}>
            Real Shimozo wallet deductions (forward + RTO shipping charges) — same source as P&amp;L&apos;s Shimozo Wallet Deduction. Grouped by transaction date (the day the deduction posted), not ship/order date.
          </div>
        </div>
        <div style={{ textAlign: "right" }}>
          <div style={{ fontSize: "22px", fontWeight: 700, color: C.ink }}>{metrics.avgCost !== null ? inr(metrics.avgCost, 0) : "—"}</div>
          <div style={{ fontSize: "11px", color: C.faint }}>avg over {metrics.count} deduction{metrics.count === 1 ? "" : "s"} · total {inr(metrics.totalCost, 0)}</div>
        </div>
      </div>
      {!hasAny ? (
        <div style={{ padding: "28px", textAlign: "center", color: C.faint, fontSize: "12px" }}>No shipping cost data for this range.</div>
      ) : (
        <div style={{ padding: "16px" }}>
          <ResponsiveContainer width="100%" height={220}>
            <ComposedChart data={metrics.trend} margin={{ top: 4, right: 12, bottom: 4, left: 4 }}>
              <CartesianGrid stroke="#eef0f5" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 10, fill: C.faint }} tickLine={false} axisLine={false} />
              <YAxis tick={{ fontSize: 10, fill: C.faint }} tickLine={false} axisLine={false} tickFormatter={(v) => `₹${v}`} />
              <RTooltip
                contentStyle={{ background: "#ffffff", border: `1px solid ${C.fieldBorder}`, borderRadius: "8px", fontSize: "12px" }}
                formatter={(v, n) => (n === "avgCost" ? [v === null ? "No data" : inr(Number(v), 0), "Avg Cost"] : [v, n])}
              />
              <Line type="monotone" dataKey="avgCost" stroke="#2a78d6" strokeWidth={2} dot={{ r: 2 }} connectNulls={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

const OUTCOME_TREND_COLORS = { delivered: "#0f9960", rto: "#dc2f4a", inTransit: "#2563eb", other: "#8a94aa" };

function DeliveryOutcomesTrendChart({ trend }: { trend: OutcomeTrendPoint[] }) {
  const hasAny = trend.some((p) => p.total > 0);
  return (
    <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", overflow: "hidden", marginBottom: "18px" }}>
      <div style={{ padding: "14px 18px", borderBottom: `1px solid ${C.border}` }}>
        <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>Delivery Outcomes Over Time</div>
        <div style={{ fontSize: "11px", color: C.faint, marginTop: "2px" }}>Delivered/In Transit/Other by order date. RTO by passbook deduction date (IST) — matches P&L, not tracking status. RTO rate (%) as a line.</div>
      </div>
      {!hasAny ? (
        <div style={{ padding: "28px", textAlign: "center", color: C.faint, fontSize: "12px" }}>No shipments in this range.</div>
      ) : (
        <div style={{ padding: "16px" }}>
          <ResponsiveContainer width="100%" height={280}>
            <ComposedChart data={trend} margin={{ top: 4, right: 12, bottom: 4, left: 4 }}>
              <CartesianGrid stroke="#eef0f5" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 10, fill: C.faint }} tickLine={false} axisLine={false} />
              <YAxis yAxisId="count" tick={{ fontSize: 10, fill: C.faint }} tickLine={false} axisLine={false} allowDecimals={false} />
              <YAxis yAxisId="rate" orientation="right" tick={{ fontSize: 10, fill: C.faint }} tickLine={false} axisLine={false} tickFormatter={(v) => `${v}%`} domain={[0, 100]} />
              <RTooltip
                contentStyle={{ background: "#ffffff", border: `1px solid ${C.fieldBorder}`, borderRadius: "8px", fontSize: "12px" }}
                formatter={(v, n) => (n === "RTO Rate" ? [`${Number(v).toFixed(1)}%`, n] : [v, n])}
              />
              <Legend wrapperStyle={{ fontSize: "11px" }} />
              <Bar yAxisId="count" dataKey="delivered" name="Delivered" stackId="s" fill={OUTCOME_TREND_COLORS.delivered} />
              <Bar yAxisId="count" dataKey="rto" name="RTO" stackId="s" fill={OUTCOME_TREND_COLORS.rto} />
              <Bar yAxisId="count" dataKey="inTransit" name="In Transit" stackId="s" fill={OUTCOME_TREND_COLORS.inTransit} />
              <Bar yAxisId="count" dataKey="other" name="Other" stackId="s" fill={OUTCOME_TREND_COLORS.other} />
              <Line yAxisId="rate" type="monotone" dataKey="rtoRatePct" name="RTO Rate" stroke="#b45309" strokeWidth={2} dot={{ r: 2 }} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

function DeliveryTimeTrendChart({ metrics }: { metrics: ReportData["deliveryTimeMetrics"] }) {
  const hasAny = metrics.trend.some((p) => p.avgDays !== null);
  return (
    <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", overflow: "hidden", marginBottom: "18px" }}>
      <div style={{ padding: "14px 18px", borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "10px" }}>
        <div>
          <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>Delivery Time Over Time</div>
          <div style={{ fontSize: "11px", color: C.faint, marginTop: "2px" }}>
            Days from order placement to delivered status, delivered orders only.
            {metrics.excluded > 0 && ` ${metrics.excluded} delivered order(s) with no dated delivered timestamp — excluded.`}
          </div>
        </div>
        <div style={{ textAlign: "right" }}>
          <div style={{ fontSize: "22px", fontWeight: 700, color: C.ink }}>{metrics.avgDays !== null ? `${metrics.avgDays.toFixed(1)}d` : "—"}</div>
          <div style={{ fontSize: "11px", color: C.faint }}>avg over {metrics.count} delivered order{metrics.count === 1 ? "" : "s"}</div>
        </div>
      </div>
      {!hasAny ? (
        <div style={{ padding: "28px", textAlign: "center", color: C.faint, fontSize: "12px" }}>No delivery-time data for this range.</div>
      ) : (
        <div style={{ padding: "16px" }}>
          <ResponsiveContainer width="100%" height={220}>
            <ComposedChart data={metrics.trend} margin={{ top: 4, right: 12, bottom: 4, left: 4 }}>
              <CartesianGrid stroke="#eef0f5" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 10, fill: C.faint }} tickLine={false} axisLine={false} />
              <YAxis tick={{ fontSize: 10, fill: C.faint }} tickLine={false} axisLine={false} tickFormatter={(v) => `${v}d`} />
              <RTooltip
                contentStyle={{ background: "#ffffff", border: `1px solid ${C.fieldBorder}`, borderRadius: "8px", fontSize: "12px" }}
                formatter={(v, n) => (n === "avgDays" ? [v === null ? "No data" : `${Number(v).toFixed(1)}d`, "Avg Delivery Time"] : [v, n])}
              />
              <Line type="monotone" dataKey="avgDays" stroke="#0f9960" strokeWidth={2} dot={{ r: 2 }} connectNulls={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

function ReportTab() {
  const today = todayIST();
  // 30d, not calendar "This Month" — on day 1-2 of a month, a
  // month-to-date default showed almost no data and looked broken (found
  // live 2026-09-01). Matches the rest of this page's date-filtered tabs
  // (Shipments/NDR/RTO/etc. all default to 30d).
  const [startDate, setStartDate] = useState(computeRange("30d", today, today, today)[0]);
  const [endDate, setEndDate] = useState(today);
  const [granularity, setGranularityState] = useState<Granularity>(defaultGranularity(computeRange("30d", today, today, today)[0], today));
  const granularityTouched = useRef(false);
  const setGranularity = useCallback((g: Granularity) => { granularityTouched.current = true; setGranularityState(g); }, []);
  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  const handleRangeChange = useCallback((s: string, e: string) => {
    setStartDate(s); setEndDate(e);
    // Re-pick a sensible granularity for the new range UNLESS the user has
    // already manually picked one via GranularityToggle — don't fight them.
    if (!granularityTouched.current) setGranularityState(defaultGranularity(s, e));
  }, []);

  useEffect(() => {
    setLoading(true); setErr("");
    fetch(`/api/shipmozo/report?start=${startDate}&end=${endDate}&granularity=${granularity}`)
      .then((r) => r.json())
      .then((d) => { if (!d.ok) setErr(d.error ?? "Failed to load report"); else setData(d); })
      .catch(() => setErr("Failed to load report"))
      .finally(() => setLoading(false));
  }, [startDate, endDate, granularity]);

  return (
    <>
      <div style={{ background: "#f1eeff", border: `1px solid #d6dbe6`, borderRadius: "8px", padding: "10px 14px", marginBottom: "14px", fontSize: "12px", color: "#7c3aed" }}>
        Computed entirely from local data — grouped SQL aggregation over already-synced shipments, no live Shimozo calls. Date filter is on order date (when the order was placed).
      </div>

      <div style={{ marginBottom: "18px" }}>
        <DateRangePicker defaultPreset="30d" onChange={handleRangeChange} />
      </div>

      {err && <Note kind="err">{err}</Note>}

      {loading && !data ? (
        <div style={{ padding: "40px", textAlign: "center", color: C.faint }}>Loading…</div>
      ) : data ? (
        <>
          <div style={{ fontSize: "11px", color: C.faint, marginBottom: "10px" }}>
            Showing <strong style={{ color: C.dim }}>{startDate} → {endDate}</strong> ({data.summary.totalShipments} shipments). Compare against the Shipments tab (all orders, no date filter) by switching to <strong style={{ color: C.dim }}>All-time</strong> above{startDate === "2000-01-01" ? " — you're viewing that now" : ""}.
            {startDate !== "2000-01-01" && (
              <> Delivered/RTO % for a recent window reads lower than reality — those outcomes take 1–3 weeks to resolve after dispatch, so orders placed near {endDate} haven&apos;t had time to land as delivered or RTO yet.</>
            )}
          </div>
          <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "10px", marginBottom: "18px" }}>
            <StatCard label="Total Shipments" value={data.summary.totalShipments} color="#4a54e1" />
            <StatCard label="Delivered" value={`${data.summary.deliveredPct.toFixed(1)}%`} color="#0f9960" sub={`${data.summary.deliveredCount} orders`} />
            <StatCard label="RTO" value={`${data.summary.rtoPct.toFixed(1)}%`} color="#dc2f4a" sub={`${data.summary.rtoCount} orders (passbook-verified)`} />
            <StatCard label="NDR" value={data.summary.ndrCount} color="#b45309" />
          </div>
          {data.summary.orphanRtoCount > 0 && (
            <Note kind="err">
              {data.summary.orphanRtoCount} additional RTO{data.summary.orphanRtoCount === 1 ? "" : "s"} charged in the wallet passbook {data.summary.orphanRtoCount === 1 ? "has" : "have"} no matching local shipment record (e.g. an unlinked Custom-channel order) — excluded from every number above and from Top Cities since there's no date or pincode to place {data.summary.orphanRtoCount === 1 ? "it" : "them"}. Not counted, not dropped silently — see the RTO tab for the full passbook-backed list.
            </Note>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "10px" }}>
            <GranularityToggle value={granularity} onChange={setGranularity} />
          </div>
          <CostTrendChart metrics={data.costMetrics} />
          <DeliveryOutcomesTrendChart trend={data.outcomeTrend} />
          <DeliveryTimeTrendChart metrics={data.deliveryTimeMetrics} />

          <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", overflow: "hidden", marginBottom: "18px" }}>
            <div style={{ padding: "14px 18px", borderBottom: `1px solid ${C.border}` }}>
              <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink }}>Status Breakdown</div>
              <div style={{ fontSize: "11px", color: C.faint, marginTop: "2px" }}>{startDate} → {endDate}</div>
            </div>
            {data.donut.length === 0 ? (
              <div style={{ padding: "28px", textAlign: "center", color: C.faint, fontSize: "12px" }}>No shipments in this range.</div>
            ) : (
              <div style={{ padding: "16px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "20px" }}>
                <ResponsiveContainer width={260} height={260}>
                  <PieChart>
                    <Pie data={data.donut} dataKey="count" nameKey="label" innerRadius={60} outerRadius={100} paddingAngle={2}>
                      {data.donut.map((d) => <Cell key={d.label} fill={DONUT_COLORS[d.label] ?? "#4a5670"} />)}
                    </Pie>
                    <RTooltip
                      contentStyle={{ background: "#ffffff", border: `1px solid ${C.fieldBorder}`, borderRadius: "8px", fontSize: "12px" }}
                      formatter={(v, n) => [`${Number(v)} (${((Number(v) / data.summary.totalShipments) * 100).toFixed(1)}%)`, String(n)]}
                    />
                  </PieChart>
                </ResponsiveContainer>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px", flex: 1, minWidth: "200px" }}>
                  {data.donut.map((d) => (
                    <div key={d.label} style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px" }}>
                      <span style={{ width: "10px", height: "10px", borderRadius: "3px", background: DONUT_COLORS[d.label] ?? "#4a5670", flexShrink: 0 }} />
                      <span style={{ color: C.ink, flex: 1 }}>{d.label}</span>
                      <span style={{ color: C.dim, fontWeight: 600 }}>{d.count}</span>
                      <span style={{ color: C.faint, width: "48px", textAlign: "right" }}>{d.pct.toFixed(1)}%</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <CourierPerformanceTable data={data.couriers} />

          <div style={{ fontSize: "11px", color: C.faint, marginBottom: "10px" }}>
            Grouped by delivery pincode ({data.cities.pincodesWithData} distinct pincodes this range), rolled up into {data.cities.citiesWithData} district-level "cities" via the Pincode reference table — not the raw (fragmenting) city string. Pincodes with no match show as "Unknown".
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: "14px" }}>
            <CityRankCard title="Top Cities — Delivered" sub="Highest successful-delivery counts" rows={data.cities.topDelivered} valueKey="delivered" valueFormat={(c) => `${c.delivered} delivered`} />
            <CityRankCard title="Top Cities — RTO" sub="Delivered vs RTO Delivered + RTO In-Transit, combined count" rows={data.cities.topRto} valueKey="rto" valueFormat={(c) => `${c.rto} RTO`} />
            <CityRankCard title="Top Cities — RTO Rate" sub={`RTO ÷ total shipments, min ${data.cities.minVolumeForRate} shipments to qualify`} rows={data.cities.topRtoRate} valueKey="rate" valueFormat={(c) => `${((c.rate ?? 0) * 100).toFixed(1)}% (${c.rto}/${c.total})`} />
          </div>
        </>
      ) : null}
    </>
  );
}

interface ProductQuantityRow {
  itemName: string;
  productTitle: string;
  variantTitle: string | null;
  variantId: string | null;
  netItemsSold: number;
  currentStock: number | null;
}
interface ProductQuantityData {
  range: { start: string; end: string };
  rows: ProductQuantityRow[];
  inventoryError: string | null;
  parseFailures: number;
}

function ProductQuantityTab() {
  const today = todayIST();
  const [startDate, setStartDate] = useState(computeRange("30d", today, today, today)[0]);
  const [endDate, setEndDate] = useState(today);
  const [data, setData] = useState<ProductQuantityData | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [sortDir, setSortDir] = useState<"desc" | "asc">("desc");

  const handleRangeChange = useCallback((s: string, e: string) => { setStartDate(s); setEndDate(e); }, []);

  useEffect(() => {
    setLoading(true); setErr("");
    fetch(`/api/shipmozo/product-quantity?start=${startDate}&end=${endDate}`)
      .then((r) => r.json())
      .then((d) => { if (!d.ok) setErr(d.error ?? "Failed to load product quantity"); else setData(d); })
      .catch(() => setErr("Failed to load product quantity"))
      .finally(() => setLoading(false));
  }, [startDate, endDate]);

  const sortedRows = useMemo(() => {
    if (!data) return [];
    // Sort the FULL dataset, not just a visible page — there's no pagination
    // here (small row count, one row per real variant), but the sort must
    // still run over everything so hero products always surface correctly.
    return [...data.rows].sort((a, b) => sortDir === "desc" ? b.netItemsSold - a.netItemsSold : a.netItemsSold - b.netItemsSold);
  }, [data, sortDir]);

  // Sum over the FULL filtered dataset (data.rows, not sortedRows/a page) —
  // sort order and any future pagination must never change this number.
  const totalNetItemsSold = useMemo(() => (data ? data.rows.reduce((s, r) => s + r.netItemsSold, 0) : 0), [data]);

  return (
    <>
      <div style={{ background: "#f1eeff", border: `1px solid #d6dbe6`, borderRadius: "8px", padding: "10px 14px", marginBottom: "14px", fontSize: "12px", color: "#7c3aed" }}>
        Net items sold = Shopify&apos;s net_items_sold (gross quantity ordered, minus refunded quantity — verified to match Shopify&apos;s own analytics exactly, IST day boundaries) — computed from synced order data, not a live Shopify call. Current stock is live from Shopify (same source as the Inventory tab).
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "18px", flexWrap: "wrap", gap: "10px" }}>
        <DateRangePicker defaultPreset="30d" onChange={handleRangeChange} />
      </div>

      {err && <Note kind="err">{err}</Note>}

      {loading && !data ? (
        <div style={{ padding: "40px", textAlign: "center", color: C.faint }}>Loading…</div>
      ) : data ? (
        <>
          <div style={{ fontSize: "11px", color: C.faint, marginBottom: "10px" }}>
            Showing <strong style={{ color: C.dim }}>{startDate} → {endDate}</strong> ({data.rows.length} variants) · Total sold: <strong style={{ color: "#0f9960" }}>{totalNetItemsSold}</strong>
          </div>
          {data.inventoryError && (
            <Note kind="err">Live inventory fetch failed ({data.inventoryError}) — Net Items Sold below is still accurate, but Current Stock may be blank for some rows.</Note>
          )}

          <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "12px", overflow: "hidden" }}>
            <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
              <thead>
                <tr style={{ background: C.field, borderBottom: `1px solid ${C.border}` }}>
                  <th style={{ textAlign: "left", padding: "10px 16px", fontWeight: 600, color: C.dim }}>Item</th>
                  <th
                    style={{ textAlign: "right", padding: "10px 16px", fontWeight: 600, color: C.dim, cursor: "pointer", userSelect: "none" }}
                    onClick={() => setSortDir((d) => (d === "desc" ? "asc" : "desc"))}
                  >
                    Net Items Sold {sortDir === "desc" ? "▼" : "▲"}
                  </th>
                  <th style={{ textAlign: "right", padding: "10px 16px", fontWeight: 600, color: C.dim }}>Current Stock</th>
                </tr>
              </thead>
              <tbody>
                {sortedRows.length === 0 ? (
                  <tr><td colSpan={3} style={{ padding: "28px", textAlign: "center", color: C.faint }}>No data for this range.</td></tr>
                ) : sortedRows.map((r) => (
                  <tr key={r.variantId ?? r.itemName} style={{ borderBottom: `1px solid ${C.border}` }}>
                    <td style={{ padding: "9px 16px", color: C.ink }}>{r.itemName}</td>
                    <td style={{ padding: "9px 16px", textAlign: "right", fontWeight: 600, color: r.netItemsSold > 0 ? "#0f9960" : C.faint }}>{r.netItemsSold}</td>
                    <td style={{ padding: "9px 16px", textAlign: "right", color: r.currentStock === null ? C.faint : r.currentStock <= 10 ? "#dc2f4a" : C.ink }}>
                      {r.currentStock === null ? "—" : r.currentStock}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}
