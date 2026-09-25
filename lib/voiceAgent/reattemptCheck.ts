import { callOpenAI } from "@/lib/aiClient";
import { CUSTOMER_AUDIO_HINT, CHECK_MODEL } from "./checkTranscript";

// Checks before an NDR AI call's "reattempt" result is acted on (posted to the
// courier's ticket). The agent's own end_call details are not enough:
//  - #3225 (2026-09-24): agent said "Friday", recorded Tuesday 29 Sep, and
//    Tuesday went on the real ticket.
//  - #3344 (2026-09-25): customer only said "Hello", "Yes", "அண்ணே?"; the agent
//    offered Saturday, then said "Sunday note kar liya" and recorded Sunday.
//    The first version of this check ("agreed AND said back") passed it,
//    because the agent itself said Sunday back.
//  - #2808 / #2872 / #3121: recorded times ("10 AM", "10 AM - 7 PM",
//    "after 9 PM") the customer never said, or said differently ("after 8").
// A separate text model reads the transcript and answers three YES/NO
// questions: did the customer agree to a re-delivery at all, did the CUSTOMER
// name or clearly accept the recorded day, and the recorded time. Anything
// other than YES — no, unsure, no transcript, model error — is NOT confirmed
// (fail safe: nothing goes to the courier, staff confirm by hand).

const CONTEXT = `You check transcripts of phone calls where an AI agent (Simran) arranges a parcel re-delivery with an Indian customer.
The customer may speak any Indian language, English, or a mix. Customer lines come from speech-to-text and may be garbled or mis-transcribed; judge only what is actually there.
${CUSTOMER_AUDIO_HINT}`;

const AGREED = `${CONTEXT}
Question: did the CUSTOMER agree to a re-delivery of the parcel?
YES if the customer asked for it, or answered the agent's re-delivery offer with a clear yes in any language
("yes", "okay", "haan", "theek hai", "kar do", "ho", "aamaa", "sari", ...), and nothing later takes it back.
NO if the customer refused, only greeted or said "hello", was confused, the reply is garbled/unrelated, only the agent talked about re-delivery, or you are not sure.
Reply with exactly one word: YES or NO.`;

const DATE = `${CONTEXT}
You are given today's date and the re-delivery date the agent RECORDED.
Question: did the CUSTOMER themselves name this day, or clearly accept this exact day when the agent proposed it?
"kal"/"tomorrow" = the day after today; "parson" = two days after today; a weekday name = the next such day.
NO if the customer never mentioned or accepted this day, accepted a different day, the agent proposed one day and then recorded another, the agent only said the day back without the customer agreeing, or you are not sure.
Reply with exactly one word: YES or NO.`;

const TIME = `${CONTEXT}
You are given the delivery time window the agent RECORDED.
Question: did the CUSTOMER themselves say this time window, or clearly accept exactly this window when the agent proposed it?
Compare the numbers exactly. If the customer said one time and the agent then said or recorded a different one
(e.g. customer "after eight", agent "after 9 PM"), answer NO — even if the customer later said "yes" to the agent's version.
Also NO if the customer never gave a time, the numbers are guessed from garbled speech, or you are not sure.
Reply with exactly one word: YES or NO.`;

export interface CheckResult {
  confirmed: boolean;
  note: string;
}

export interface ReattemptCheckResult {
  agreed: CheckResult;
  date: CheckResult | null; // null: no date recorded, nothing to check
  time: CheckResult | null; // null: no time recorded, nothing to check
}

function spoken(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" })
    .format(new Date(Date.UTC(y, m - 1, d, 12)));
}

async function ask(label: string, system: string, prompt: string): Promise<CheckResult> {
  try {
    const answer = (await callOpenAI(system, prompt, { maxTokens: 3, model: CHECK_MODEL })).trim().toUpperCase();
    if (answer.startsWith("YES")) return { confirmed: true, note: `${label} check: matches the call` };
    return { confirmed: false, note: `${label} check answered "${answer || "(empty)"}"` };
  } catch (e) {
    return { confirmed: false, note: `${label} check failed (${e instanceof Error ? e.message : String(e)})` };
  }
}

export async function checkReattempt(
  transcript: string | null,
  recorded: { date: string | null; time: string | null },
  todayIso: string,
): Promise<ReattemptCheckResult> {
  if (!transcript || !/^customer:|^user:/im.test(transcript)) {
    const none = { confirmed: false, note: "no customer speech in the transcript" };
    return { agreed: none, date: recorded.date ? none : null, time: recorded.time ? none : null };
  }
  const t = `Transcript:\n${transcript.slice(0, 12000)}`;
  const [agreed, date, time] = await Promise.all([
    ask("agreement", AGREED, t),
    recorded.date
      ? ask("date", DATE, `Today: ${spoken(todayIso)}\nRecorded re-delivery date: ${spoken(recorded.date)}\n\n${t}`)
      : Promise.resolve(null),
    recorded.time ? ask("time", TIME, `Recorded time window: ${recorded.time}\n\n${t}`) : Promise.resolve(null),
  ]);
  return { agreed, date, time };
}
