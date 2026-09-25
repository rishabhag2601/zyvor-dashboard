import { callOpenAI } from "@/lib/aiClient";
import { CUSTOMER_AUDIO_HINT, CHECK_MODEL } from "./checkTranscript";

// Second check before an AI call's "confirmed" outcome is applied (added
// 2026-09-25). Cancels already had one (cancelCheck.ts); confirms went
// through on the agent's word alone. Real cases from the 2026-09-25 review:
//  - #3454: the recording has the customer saying "नहीं" (no) to the confirm
//    question — the live transcript heard "Hello." — and the agent said
//    "let me quickly confirm" and confirmed.
//  - #3342: the customer asked "wo jewellery order kidhar hai?" and got confirmed.
//  - #3439: "haan, batao" (yes, go on — i.e. keep talking) taken as a confirm.
// A wrong confirm ships an unwanted COD parcel (RTO cost), while a wrong
// "unclear" only costs one more call, so anything other than a clear YES —
// no, unsure, no customer speech, model error — is NOT confirmed.

const SYSTEM = `You check transcripts of phone calls where an AI agent (Simran) asks an Indian customer to confirm their cash-on-delivery order.
The customer may speak any Indian language, English, or a mix. Customer lines come from speech-to-text and may be garbled; judge only what is actually there.
Question: did the CUSTOMER clearly say yes to confirming the order, in reply to the agent asking whether to confirm it?
YES examples (any language): "haan", "haan ji", "ji haan", "yes", "confirm", "confirm kar do", "kar do", "theek hai", "bilkul", "okay confirm", "aamaa", "howdu", "avunu", "hoy", "ho".
Answer NO if: the customer said no / "nahi"; only greeted or said "hello"; asked a question (where is my order, what is it, who is this) without then saying yes;
said "haan bolo" / "haan batao" / "ji boliye" (that means "go on, I'm listening", not a confirmation); was confused; the reply is garbled or unrelated;
only the agent said the order is confirmed; or you are not sure.
${CUSTOMER_AUDIO_HINT}
Reply with exactly one word: YES or NO.`;

export interface ConfirmCheckResult {
  confirmed: boolean;
  note: string;
}

export async function transcriptConfirmsConfirm(transcript: string | null): Promise<ConfirmCheckResult> {
  if (!transcript || !/^customer:|^user:/im.test(transcript)) {
    return { confirmed: false, note: "no customer speech in the transcript" };
  }
  try {
    const answer = (await callOpenAI(SYSTEM, `Transcript:\n${transcript.slice(0, 12000)}`, { maxTokens: 3, model: CHECK_MODEL })).trim().toUpperCase();
    if (answer.startsWith("YES")) return { confirmed: true, note: "confirm check: customer clearly said yes" };
    return { confirmed: false, note: `confirm check answered "${answer || "(empty)"}" — customer did not clearly confirm` };
  } catch (e) {
    return { confirmed: false, note: `confirm check failed (${e instanceof Error ? e.message : String(e)}) — not confirming` };
  }
}
