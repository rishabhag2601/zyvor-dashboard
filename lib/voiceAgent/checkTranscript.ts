// Transcript text handed to the second-opinion checks (confirmCheck,
// cancelCheck, reattemptCheck). Added 2026-09-25: the in-call customer lines
// come from streaming speech-to-text on short turns and are often garbled —
// real call #3457 "हाँ हाँ, कंफर्म कर दो" was logged as "हाँ, माते फ़रक गदो",
// so the confirm check overrode a real confirm. The voice agent now also
// transcribes the customer's whole side in one pass after the call
// (~/voice-agent server.py _transcribe_customer_audio) and sends it as
// customer_audio_transcript; the checks see both. The stored/displayed
// transcript is unchanged.
export const CUSTOMER_AUDIO_SECTION_TITLE = "[Customer's side, re-transcribed in one pass from the call audio after the call — more accurate than the per-turn customer lines above]";

export function transcriptForChecks(transcript: string | null, customerAudioTranscript: unknown): string | null {
  const extra = typeof customerAudioTranscript === "string" ? customerAudioTranscript.trim() : "";
  if (!extra) return transcript;
  return `${transcript ?? ""}\n\n${CUSTOMER_AUDIO_SECTION_TITLE}\ncustomer: ${extra}`.trim();
}

// Model for the YES/NO transcript checks (confirm / cancel / NDR). They decide
// whether a real order ships or is cancelled, and gpt-4o-mini flip-flopped on
// #3435 (2026-09-25), so they use the stronger model. VOICE_CHECK_MODEL
// overrides.
export const CHECK_MODEL = process.env.VOICE_CHECK_MODEL || "gpt-4o";

// Added to each check's system prompt so it knows how to use the section.
// Neither version is always right: the one-pass re-transcription fixed #3457
// ("confirm kar do" garbled live) but shrank #3435's clear "हाँ कंफर्म है" to
// just "confirm?" (2026-09-25). So a clear answer in either version counts
// unless the other one clearly says something different.
export const CUSTOMER_AUDIO_HINT = `If the transcript ends with a section titled "[Customer's side, re-transcribed in one pass ...]", you have two imperfect transcriptions of the same customer speech: the per-turn customer lines, and that one-pass section. Either can drop or garble words. A customer statement counts if EITHER version clearly shows it, unless the other version clearly says something different (for example "nahi" / "no" / "cancel"). Missing words, a question mark, or a shorter version are NOT a contradiction. Use the per-turn lines for the order of the conversation.`;

// Voicemail / operator messages instead of a person (seen live 2026-09-25 on
// #3447 and #3413: "Your call has been forwarded to voicemail ... record your
// message"). Such a call never reached the customer.
const VOICEMAIL_RE = /voice ?mail|record your message|at the tone|not available|not reachable|switched off|out of (the )?coverage|does not exist|busy on another call|call you back later|uplabdh nahi|pahunch se bahar|band hai/i;

export function looksLikeVoicemail(customerAudioTranscript: unknown): boolean {
  return typeof customerAudioTranscript === "string" && VOICEMAIL_RE.test(customerAudioTranscript);
}

// True when a "connected" call never actually reached a person: nobody spoke
// back (no customer lines) and either the one-pass audio is a voicemail /
// operator message, or the agent ended it for no reply after the greeting.
export function connectedButNotReached(transcript: string | null, customerAudioTranscript: unknown, note: unknown): boolean {
  const customerSpoke = !!transcript && /^(customer|user):\s*\S/im.test(transcript);
  if (looksLikeVoicemail(customerAudioTranscript) && !customerSpoke) return true;
  return !customerSpoke && typeof note === "string" && note.includes("no reply after the greeting");
}
