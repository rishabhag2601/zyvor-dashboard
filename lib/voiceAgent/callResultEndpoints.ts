// Every VoiceAgentLog endpoint name that records a finished call's result.
// Anything that reads call results back (the cancel-escalation rule, the AI
// Calling history drawer, Shipping's call-detail popup) filters on this list,
// so a new call provider only needs adding here. Own file (not callResult.ts)
// so callOutcome.ts can import it without a circular import.
export const CALL_RESULT_ENDPOINTS = ["sarvam-webhook", "plivo-webhook"] as const;
export type CallResultEndpoint = (typeof CALL_RESULT_ENDPOINTS)[number];
