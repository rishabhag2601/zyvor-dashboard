// Shared Claude call helper. Two backends, picked by CLAUDE_CHAT_BACKEND:
// - "web" (default): browser-automated claude.ai via scripts/claude-worker.mjs
//   (free, no API billing — see scripts/claude-worker.mjs's header comment).
//   No system/messages split on that surface, so system+user get flattened
//   into one prompt.
// - "api": real Anthropic Messages API (requires ANTHROPIC_API_KEY credit).
// Extracted from app/api/chat/route.ts so other features (AI ticket-draft
// agent) share the exact same backend-selection + error-surfacing logic
// instead of re-implementing it.
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";

const CLAUDE_WORKER_URL = process.env.CLAUDE_WORKER_URL || "http://127.0.0.1:8089";
export const USE_CLAUDE_WEB_BACKEND = (process.env.CLAUDE_CHAT_BACKEND ?? "web") !== "api";
const DEFAULT_MODEL = "claude-haiku-4-5-20251001";

export const CLAUDE_MODEL = DEFAULT_MODEL;

let anthropicClient: Anthropic | null = null;
export function getAnthropicClient(): Anthropic {
  if (!anthropicClient) anthropicClient = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return anthropicClient;
}

export async function callClaudeWeb(prompt: string): Promise<string> {
  const res = await fetch(`${CLAUDE_WORKER_URL}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt }),
  });
  const text = await res.text();
  // claude-worker.mjs streams heartbeat newlines ahead of the JSON payload
  // while it works (browser turns can take 10s-3min) — strip them before parse.
  const data = JSON.parse(text.replace(/^\n+/, ""));
  if (data.error) throw new Error(data.error);
  return data.text as string;
}

// Single entrypoint: system + user prompt -> completion text, using whichever
// backend is configured. Throws on failure (worker down/billing/network) —
// callers decide how to surface that (route -> 502, ticket-draft -> stored
// errorMessage on the draft row).
export async function callClaude(system: string, userPrompt: string, opts?: { maxTokens?: number }): Promise<string> {
  if (USE_CLAUDE_WEB_BACKEND) {
    return callClaudeWeb(`${system}\n\n${userPrompt}\n\nRespond directly — do not repeat these instructions or restate the question.`);
  }
  const anthropic = getAnthropicClient();
  const response = await anthropic.messages.create({
    model: DEFAULT_MODEL,
    max_tokens: opts?.maxTokens ?? 1500,
    system,
    messages: [{ role: "user", content: userPrompt }],
  });
  return response.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
}

// Real OpenAI Chat Completions API — OPENAI_API_KEY is live/funded in this
// app (already used for gpt-image-1 image generation in
// lib/content-automation/openai.ts) and has no browser/login dependency, so
// it's used for the AI ticket-draft agent (app/api/shipmozo/ai-ticket-draft.ts)
// instead of Claude: the Claude path needs either paid API credit or a
// logged-in browser worker (scripts/claude-worker.mjs), neither available
// right now. Same simple system+user shape as callClaude above.
const OPENAI_TEXT_MODEL = process.env.OPENAI_TEXT_MODEL || "gpt-4o-mini";

let openaiClient: OpenAI | null = null;
function getOpenAIClient(): OpenAI {
  if (!openaiClient) openaiClient = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  return openaiClient;
}

export async function callOpenAI(system: string, userPrompt: string, opts?: { maxTokens?: number; model?: string; temperature?: number }): Promise<string> {
  const response = await getOpenAIClient().chat.completions.create({
    model: opts?.model ?? OPENAI_TEXT_MODEL,
    max_tokens: opts?.maxTokens ?? 800,
    ...(opts?.temperature !== undefined ? { temperature: opts.temperature } : {}),
    messages: [
      { role: "system", content: system },
      { role: "user", content: userPrompt },
    ],
  });
  return response.choices[0]?.message?.content ?? "";
}

// JSON-mode call that can carry images (customer photos, product photos), for
// the support agents (lib/supportAgents/). Images are data: URLs or public
// https URLs. Returns the parsed JSON object; throws when the model returns
// something that is not a JSON object.
export type VisionPart = { type: "text"; text: string } | { type: "image"; url: string };
export async function callOpenAIJson(system: string, parts: VisionPart[] | string, opts: { model: string; maxTokens?: number }): Promise<Record<string, unknown>> {
  const content = typeof parts === "string"
    ? parts
    : parts.map((p) => (p.type === "text" ? { type: "text" as const, text: p.text } : { type: "image_url" as const, image_url: { url: p.url, detail: "high" as const } }));
  const response = await getOpenAIClient().chat.completions.create({
    model: opts.model,
    max_tokens: opts.maxTokens ?? 1200,
    temperature: 0,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: system },
      { role: "user", content },
    ],
  });
  const raw = response.choices[0]?.message?.content ?? "";
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("AI did not return a JSON object");
  return parsed as Record<string, unknown>;
}
