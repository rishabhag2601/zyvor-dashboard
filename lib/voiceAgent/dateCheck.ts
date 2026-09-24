import { callOpenAI } from "@/lib/aiClient";

// Second check before an NDR AI call's agreed re-delivery date is posted to
// the courier's ticket (added 2026-09-24). Real incident: NDR order #3225 —
// the agent told the customer "maine Friday ke liye note kar liya hai" but
// passed preferred_date = Tuesday 29 Sep to end_call, and Tuesday went on the
// real ticket. A separate text model reads the transcript and must agree the
// recorded date is the day actually agreed and said back. Anything else — no,
// unsure, model error — is NOT confirmed (fail safe: don't post, flag staff).

const SYSTEM = `You check transcripts of phone calls where an AI agent arranges a parcel re-delivery with an Indian customer.
The call may be in any Indian language or a mix; the transcript may be garbled.
You are given today's date and the re-delivery date the agent RECORDED.
Question: is the recorded date the day the customer agreed to, AND the day the agent said back to the customer?
"kal"/"tomorrow" means the day after today; "parson" means two days after today; weekday names mean the next such day.
Answer NO if the agent said a different day than the recorded one, the customer named a different day, or the day is unclear.
Reply with exactly one word: YES or NO.`;

export interface DateCheckResult {
  confirmed: boolean;
  note: string;
}

function spoken(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" })
    .format(new Date(Date.UTC(y, m - 1, d, 12)));
}

export async function transcriptConfirmsDate(transcript: string | null, recordedIso: string, todayIso: string): Promise<DateCheckResult> {
  if (!transcript) return { confirmed: false, note: "no transcript to check the date against" };
  try {
    const answer = (await callOpenAI(
      SYSTEM,
      `Today: ${spoken(todayIso)}\nRecorded re-delivery date: ${spoken(recordedIso)}\n\nTranscript:\n${transcript.slice(0, 12000)}`,
      { maxTokens: 3 },
    )).trim().toUpperCase();
    if (answer.startsWith("YES")) return { confirmed: true, note: "date check: matches the call" };
    return { confirmed: false, note: `date check answered "${answer || "(empty)"}" — recorded ${spoken(recordedIso)} doesn't match what was agreed on the call` };
  } catch (e) {
    return { confirmed: false, note: `date check failed (${e instanceof Error ? e.message : String(e)})` };
  }
}
