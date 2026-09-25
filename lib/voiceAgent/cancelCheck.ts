import { callOpenAI } from "@/lib/aiClient";
import { CUSTOMER_AUDIO_HINT, CHECK_MODEL } from "./checkTranscript";

// Second check before an AI call's "cancelled" outcome can trigger a REAL,
// irreversible Shimozo + Shopify cancel (added 2026-09-24). Real incident:
// order #3441 — a customer (Kerala number, almost certainly speaking
// Malayalam, transcribed as Hindi/Tamil fragments: "assalam walaikum",
// "let's see", "aapne kya kaha? hello", "namaste") never asked to cancel,
// but the voice agent ended the call with outcome "cancelled" and the
// summary "Customer explicitly said they do not want the order", and the
// order was cancelled for real. The agent's own outcome is not enough on its
// own: a separate text model reads the transcript and must confirm the
// CUSTOMER clearly asked to cancel. Anything else — no, unsure, no
// transcript, model error — is treated as NOT confirmed (fail safe).

const SYSTEM = `You check transcripts of phone calls between an AI agent and an Indian e-commerce customer about their order.
The customer may speak any Indian language or a mix, and the transcript may be garbled or mis-transcribed.
Question: did the CUSTOMER themselves clearly and explicitly say they want to cancel the order / do not want it
(e.g. "cancel kar do", "mujhe nahi chahiye", "order cancel karna hai", "I don't want it", or the same in another language),
with nothing later in the call taking it back?
Answer NO if: the customer only greeted, was confused, asked questions, said "let's see" / "later" / "I'll think",
the speech is unclear or garbled, only the agent mentioned cancelling, or you are not sure.
${CUSTOMER_AUDIO_HINT}
Reply with exactly one word: YES or NO.`;

export interface CancelCheckResult {
  confirmed: boolean;
  note: string;
}

export async function transcriptConfirmsCancel(transcript: string | null): Promise<CancelCheckResult> {
  if (!transcript || !/^customer:|^user:/im.test(transcript)) {
    return { confirmed: false, note: "no customer speech in the transcript" };
  }
  try {
    const answer = (await callOpenAI(SYSTEM, `Transcript:\n${transcript.slice(0, 12000)}`, { maxTokens: 3, model: CHECK_MODEL })).trim().toUpperCase();
    if (answer.startsWith("YES")) return { confirmed: true, note: "transcript check: customer clearly asked to cancel" };
    return { confirmed: false, note: `transcript check answered "${answer || "(empty)"}" — customer did not clearly ask to cancel` };
  } catch (e) {
    return { confirmed: false, note: `transcript check failed (${e instanceof Error ? e.message : String(e)}) — not cancelling` };
  }
}
