import { NextRequest, NextResponse } from "next/server";

// Auth for the Sarvam voice-agent tool endpoints (app/api/voice-agent/*) —
// these are hit directly by Sarvam's servers mid-call, never by a browser,
// so they carry no session cookie and are excluded from middleware.ts's
// normal auth gate entirely (see that file's matcher). This shared secret is
// the ONLY barrier between them and the public internet. Fail closed if the
// env var itself isn't set (never fall back to a default/dev secret — these
// routes are live on prod ports reachable from the internet).
const HEADER = "x-sarvam-secret";

export function checkSarvamSecret(req: NextRequest): boolean {
  const expected = process.env.SARVAM_TOOL_SECRET;
  if (!expected) return false;
  const got = req.headers.get(HEADER);
  return !!got && got === expected;
}

export function unauthorized(): NextResponse {
  return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
}

// Sarvam's Instant Outbound result webhook (POST to whatever URL we hand it
// in webhook_config.url) has no documented header/signature auth — its
// payload schema only exposes {url, metadata}, no custom-header option — so
// unlike the X-Sarvam-Secret tool endpoints above, we can't have Sarvam send
// a header back. Instead we embed the secret as a query param in the URL WE
// construct and hand to Sarvam at trigger time (lib/voiceAgent/triggerCall.ts),
// and verify it here. Deliberately a separate env var (SARVAM_WEBHOOK_SECRET)
// from SARVAM_TOOL_SECRET — different auth surface, different rotation
// lifecycle (SARVAM_TOOL_SECRET is Sarvam→us for tool calls; this is also
// Sarvam→us but only ever reachable via a URL we generate ourselves).
const WEBHOOK_QUERY_PARAM = "secret";

export function checkSarvamWebhookSecret(req: NextRequest): boolean {
  const expected = process.env.SARVAM_WEBHOOK_SECRET;
  if (!expected) return false;
  const got = req.nextUrl.searchParams.get(WEBHOOK_QUERY_PARAM);
  return !!got && got === expected;
}

// Simple in-memory sliding-window limiter, one bucket per endpoint name —
// Sarvam is the only caller (single shared secret, not per-caller keys), so
// limiting per endpoint is what actually protects against a runaway loop or
// a leaked secret being hammered. Same in-memory-Map pattern already used by
// lib/zyvorAuth.ts's login rate limiter: resets on process restart, fine at
// this scale (PM2 single fork-mode process).
const WINDOW_MS = 60_000;
const buckets = new Map<string, number[]>();

export function checkRateLimit(endpoint: string, max = 60): boolean {
  const now = Date.now();
  const hits = (buckets.get(endpoint) ?? []).filter((t) => now - t < WINDOW_MS);
  if (hits.length >= max) {
    buckets.set(endpoint, hits);
    return false;
  }
  hits.push(now);
  buckets.set(endpoint, hits);
  return true;
}

export function rateLimited(): NextResponse {
  return NextResponse.json({ ok: false, error: "Rate limit exceeded, try again shortly" }, { status: 429 });
}

// Result webhook from our own Plivo + OpenAI voice agent (~/voice-agent,
// voice.zyvor.fashion). Same ?secret= pattern as sarvam-webhook: the URL,
// secret included, is built here at trigger time (triggerCall.ts) and handed
// to the agent, which POSTs back to it. Separate env var from Sarvam's so the
// two providers rotate independently.
export function checkVoiceAgentWebhookSecret(req: NextRequest): boolean {
  const expected = process.env.VOICE_AGENT_WEBHOOK_SECRET;
  if (!expected) return false;
  const got = req.nextUrl.searchParams.get(WEBHOOK_QUERY_PARAM);
  return !!got && got === expected;
}
