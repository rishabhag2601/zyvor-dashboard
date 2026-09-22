// Sarvam's Analytics "attempts" API — the only place a call RECORDING lives.
// The Instant Outbound result webhook (sarvam-webhook) DOES carry a
// `recording_url` key in its raw payload (confirmed live 2026-09-22 by
// inspecting real VoiceAgentLog.requestJson rows), but it has been null on
// every one of 200+ real calls checked and isn't even documented at
// https://docs.sarvam.ai/api-reference/instant-outbound/webhook-payload — not
// a field this app can rely on. This Analytics endpoint, keyed by
// interaction_id (already stored on VoiceAgentLog.interactionId for every
// sarvam-webhook call), DOES return a real, populated audio_url — verified
// live 2026-09-22 against a real call.
// https://docs.sarvam.ai/api-reference/analytics/attempts
//
// KNOWN LIMITATION, Sarvam platform side, not fixable here: the returned
// audio_url (host indus.sarvam.ai) is blocked by Cloudflare's bot-management
// challenge for THIS server — reproduced identically via curl AND this
// module's own fetch(), both with and without the X-API-Key header, both
// from this box's real production IP. The JSON "attempts" API above (host
// apps.sarvam.ai) has no such block — only the actual media host does. This
// means: (1) a server-side proxy/download of the audio from this box is not
// currently possible, and (2) a plain browser <audio src> pointed straight
// at it may also fail for any staff browser that isn't itself logged into
// Sarvam's own console (the URL carries no signature/token, just identifying
// query params, suggesting it's meant for use from within Sarvam's own
// authenticated app, not third-party embedding). The UI still surfaces the
// URL (both as an <audio> tag and a direct link) since it may work for a
// browser that happens to pass Cloudflare's check and/or already carry a
// Sarvam session cookie — see app/[store]/shipping/page.tsx's
// AiCancellationCallModal.
const SARVAM_ANALYTICS_BASE = "https://apps.sarvam.ai/api/analytics/v1";

export interface CallRecordingResult {
  audioUrl: string | null;
  error: string | null;
}

// start_datetime/end_datetime are required by the endpoint even when
// filter_conditions pins an exact interaction_id — a generous ±2 day window
// around the call's own logged timestamp comfortably contains it without
// needing the exact call time to be known precisely.
export async function fetchCallRecordingUrl(interactionId: string, around: Date): Promise<CallRecordingResult> {
  const apiKey = process.env.SARVAM_API_KEY;
  const orgId = process.env.SARVAM_ORG_ID;
  const workspaceId = process.env.SARVAM_WORKSPACE_ID;
  const appId = process.env.SARVAM_APP_ID;
  if (!apiKey || !orgId || !workspaceId || !appId) {
    return { audioUrl: null, error: "Sarvam Analytics API not configured (missing SARVAM_API_KEY/SARVAM_ORG_ID/SARVAM_WORKSPACE_ID/SARVAM_APP_ID)" };
  }

  const windowMs = 2 * 24 * 60 * 60 * 1000;
  const start = new Date(around.getTime() - windowMs).toISOString();
  const end = new Date(around.getTime() + windowMs).toISOString();
  const filterConditions = JSON.stringify([{ id: "1", field: "interaction_id", operator: "equals", value: interactionId }]);

  const url = `${SARVAM_ANALYTICS_BASE}/${encodeURIComponent(orgId)}/${encodeURIComponent(workspaceId)}/${encodeURIComponent(appId)}/attempts`
    + `?start_datetime=${encodeURIComponent(start)}&end_datetime=${encodeURIComponent(end)}&limit=5&filter_conditions=${encodeURIComponent(filterConditions)}`;

  let res: Response;
  try {
    res = await fetch(url, { headers: { "X-API-Key": apiKey } });
  } catch (e) {
    return { audioUrl: null, error: `Sarvam Analytics API request failed: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    return { audioUrl: null, error: `Sarvam Analytics API returned ${res.status}${text ? `: ${text.slice(0, 300)}` : ""}` };
  }

  const json = await res.json().catch(() => null) as { items?: { interaction_id?: string; audio_url?: string | null }[] } | null;
  const item = json?.items?.find((i) => i.interaction_id === interactionId) ?? json?.items?.[0];
  if (!item) return { audioUrl: null, error: "No matching attempt found in Sarvam's Analytics API for this interaction_id" };
  if (!item.audio_url) return { audioUrl: null, error: "Attempt found, but Sarvam has no audio_url for this call (recording may not be available)" };
  return { audioUrl: item.audio_url, error: null };
}
