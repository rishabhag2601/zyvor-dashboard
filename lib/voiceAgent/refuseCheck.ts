import { callOpenAI } from "@/lib/aiClient";
import { CUSTOMER_AUDIO_HINT, CHECK_MODEL } from "./checkTranscript";

// Second check before an NDR call's "refused" outcome is recorded (added
// 2026-09-30). Real incident: order #3568 — the agent itself offered "phir bhi
// agar aap nahi chahte, to main note kar leti hoon" in the same turn as a
// re-delivery offer, took the customer's "ठीक है" as a refusal and ended the
// call while the customer was saying "कल के टाइम आप भेज सकते हैं". A refusal
// sends the parcel back to us (RTO), so the agent's own outcome is not enough:
// a separate text model must confirm the CUSTOMER clearly said they don't want
// the order. Anything else — no, unsure, no transcript, model error — is
// treated as NOT confirmed and recorded as unclear for staff to call back.

const SYSTEM = `You check transcripts of phone calls between an AI agent and an Indian e-commerce customer whose parcel delivery failed.
The customer may speak any Indian language or a mix, and the transcript may be garbled or mis-transcribed.
Question: did the CUSTOMER themselves clearly and explicitly say they do not want the order / parcel any more
(e.g. "mujhe nahi chahiye", "cancel kar do", "maine mana kar diya", "wapas bhej do", "I don't want it", or the same in another language),
with nothing later in the call taking it back (such as asking for delivery on some day)?
Answer NO if: only the agent mentioned not wanting / cancelling / noting a refusal and the customer only said "theek hai", "haan", "ji" or similar;
the customer asked for delivery, a day or a time; the customer only greeted, was confused, asked questions or explained why delivery failed;
the speech is unclear or garbled; or you are not sure.
${CUSTOMER_AUDIO_HINT}
Reply with exactly one word: YES or NO.`;

export interface RefuseCheckResult {
  confirmed: boolean;
  note: string;
}

export async function transcriptConfirmsRefusal(transcript: string | null): Promise<RefuseCheckResult> {
  if (!transcript || !/^customer:|^user:/im.test(transcript)) {
    return { confirmed: false, note: "no customer speech in the transcript" };
  }
  try {
    const answer = (await callOpenAI(SYSTEM, `Transcript:\n${transcript.slice(0, 12000)}`, { maxTokens: 3, model: CHECK_MODEL })).trim().toUpperCase();
    if (answer.startsWith("YES")) return { confirmed: true, note: "transcript check: customer clearly refused the order" };
    return { confirmed: false, note: `transcript check answered "${answer || "(empty)"}" — customer did not clearly refuse the order` };
  } catch (e) {
    return { confirmed: false, note: `refusal transcript check failed (${e instanceof Error ? e.message : String(e)}) — not recorded as refused` };
  }
}
