// Pure helpers for the "AI Calling" module shared between server routes and
// client components (Shipping page, AI Calling module UI) — deliberately
// free of any server-only import (getDb/@libsql) so a "use client" file can
// import it safely. Server-side state-machine logic lives in
// lib/voiceAgent/aiCalling.ts, which re-exports these.
// Both caps removed 2026-09-22 — an order can now be dialed unlimited times
// and never auto-cancels from attempt count; it only leaves the callable
// queue on a customer-stated confirm/cancel (or a manual override). Kept as
// named constants (no longer read for any cap check) only because "exhausted"
// — a value already written to real historical AiCallOrder rows before this
// change — still needs SOME denominator-free label; see formatAiCallLabel.
export const MAX_AI_CALL_ATTEMPTS = 5;
export const MAX_AI_CALLS_PER_DAY = 2;

export function isAiConfirmed(outcome: string | null | undefined): boolean {
  return outcome === "confirmed";
}

// RTO-risk-based confirmation (2026-09-16) — a CONFIRM outcome from a
// customer with a risky order history (see lib/voiceAgent/aiCalling.ts's
// assessCustomerRtoRisk) is stored as this PARTIAL state instead of
// "confirmed": only 1st Call is marked confirmed (display-only override,
// never a real OrderCall row — see applyAiCallOutcome), full ship-it
// auto-confirm is withheld, and the order is held for a human to resolve via
// the 2nd Call button. Distinct from "confirmed" so isAiConfirmed/the ship
// queue never treat it as ready to ship, and distinct from "cancelled" so
// isAiCancelled never treats it as a cancel either.
export const AI_CONFIRMED_PARTIAL = "confirmed_partial" as const;

export function isAiPendingReview(outcome: string | null | undefined): boolean {
  return outcome === AI_CONFIRMED_PARTIAL;
}

// Both a customer-requested cancel and a 5-attempt exhaustion auto-cancel
// count as "cancelled" for display/unified-confirmation purposes — see
// lib/voiceAgent/aiCalling.ts's applyAiCallOutcome for why they're stored as
// distinct raw values ("cancelled" vs "exhausted").
export function isAiCancelled(outcome: string | null | undefined): boolean {
  return outcome === "cancelled" || outcome === "exhausted";
}

// Human label for Shipping's "AI Call" column. null when there's no
// AiCallOrder row at all (order was never in the AI-calling queue).
export function formatAiCallLabel(row: { outcome: string | null; attempts: number; outcomeAttempt: number | null } | null | undefined): string | null {
  if (!row) return null;
  if (row.outcome === "confirmed") return `Confirmed (call ${row.outcomeAttempt ?? row.attempts})`;
  if (row.outcome === AI_CONFIRMED_PARTIAL) return `Confirmed (call ${row.outcomeAttempt ?? row.attempts}) — review`;
  if (row.outcome === "cancelled") return `Cancelled (call ${row.outcomeAttempt ?? row.attempts})`;
  if (row.outcome === "exhausted") return `Cancelled (${MAX_AI_CALL_ATTEMPTS}/${MAX_AI_CALL_ATTEMPTS} not reached)`; // historical rows only — no longer produced
  if (row.outcome === "wrong_person") return `Wrong person (call ${row.outcomeAttempt ?? row.attempts})`;
  if (row.attempts > 0) return `Not reached (${row.attempts})`; // uncapped — no "/N" denominator since attempts no longer limited
  return null;
}
