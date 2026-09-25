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

// Added to each check's system prompt so it knows how to use the section.
export const CUSTOMER_AUDIO_HINT = `If the transcript ends with a section titled "[Customer's side, re-transcribed in one pass ...]", that is everything the customer said, transcribed from the audio in one go. It is more accurate than the per-turn customer lines: use it to decide what the customer actually said, and the per-turn lines for the order of the conversation.`;
