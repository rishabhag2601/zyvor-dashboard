// Pure helpers for the "AI Calling" module shared between server routes and
// client components (Shipping page, AI Calling module UI) — deliberately
// free of any server-only import (getDb/@libsql) so a "use client" file can
// import it safely. Server-side state-machine logic lives in
// lib/voiceAgent/aiCalling.ts, which re-exports these.
export const MAX_AI_CALL_ATTEMPTS = 5;
export const MAX_AI_CALLS_PER_DAY = 2;

export function isAiConfirmed(outcome: string | null | undefined): boolean {
  return outcome === "confirmed";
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
  if (row.outcome === "cancelled") return `Cancelled (call ${row.outcomeAttempt ?? row.attempts})`;
  if (row.outcome === "exhausted") return `Cancelled (${MAX_AI_CALL_ATTEMPTS}/${MAX_AI_CALL_ATTEMPTS} not reached)`;
  if (row.outcome === "wrong_person") return `Wrong person (call ${row.outcomeAttempt ?? row.attempts})`;
  if (row.attempts > 0) return `Not reached (${row.attempts}/${MAX_AI_CALL_ATTEMPTS})`;
  return null;
}
