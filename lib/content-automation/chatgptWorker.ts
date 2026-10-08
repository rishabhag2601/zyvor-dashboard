// Client for the local ChatGPT browser worker (scripts/chatgpt-worker.mjs).
// Free img2img via the ChatGPT subscription — no API key. The worker drives a
// logged-in Chrome: attaches the product photo + pastes Claude's prompt verbatim.

const WORKER_URL = process.env.CHATGPT_WORKER_URL || "http://127.0.0.1:8088";

export function chatgptBackendEnabled(): boolean {
  return process.env.IMAGE_BACKEND === "chatgpt";
}

export interface ChatGPTSource {
  buf: Buffer;
  mime: string;
}

// img2img: source product photo(s) + Claude's prompt -> base64 PNG. Multiple
// sources (pair/set products) are all attached to the same ChatGPT message.
// Timeout must cover queue wait, not just one generation: the worker runs one
// tab at a time (MAX_CONCURRENCY=1), so with 6 prompts the last one can sit in
// the worker queue behind 5 earlier runs (~2–5 min each, more if a rate-limit
// backoff kicks in) before its own run starts.
export async function generateViaChatGPT(
  sources: ChatGPTSource[],
  prompt: string,
  timeoutMs = 2_100_000
): Promise<string> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${WORKER_URL}/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        images: sources.map((s) => ({ b64: s.buf.toString("base64"), mime: s.mime })),
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const { error } = await res.json().catch(() => ({ error: `worker HTTP ${res.status}` }));
      throw new Error(`chatgpt-worker: ${error}`);
    }
    // Worker streams "\n" heartbeats before the JSON payload (keeps undici's
    // 300s headersTimeout from killing queued generations) and reports failures
    // in-band as { error } since the 200 status is already committed.
    const { b64, error } = (await res.json()) as { b64?: string; error?: string };
    if (error) throw new Error(`chatgpt-worker: ${error}`);
    if (!b64) throw new Error("chatgpt-worker returned no image");
    return b64;
  } catch (err) {
    if ((err as Error).name === "AbortError") throw new Error("chatgpt-worker timed out");
    throw err;
  } finally {
    clearTimeout(t);
  }
}

// Thread mode: single ChatGPT tab, multi-turn generation.
async function workerPost<T>(path: string, body: unknown, timeoutMs: number): Promise<T> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${WORKER_URL}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const { error } = await res.json().catch(() => ({ error: `worker HTTP ${res.status}` }));
      throw new Error(`chatgpt-worker${path}: ${error}`);
    }
    const data = (await res.json()) as T & { error?: string };
    if (data && typeof data === "object" && data.error) {
      throw new Error(`chatgpt-worker${path}: ${data.error}`);
    }
    return data;
  } catch (err) {
    if ((err as Error).name === "AbortError") throw new Error(`chatgpt-worker${path} timed out`);
    throw err;
  } finally {
    clearTimeout(t);
  }
}

export async function startChatGPTThread(sourceBuf: Buffer, sourceMime: string): Promise<string> {
  const { threadId } = await workerPost<{ threadId: string }>(
    "/thread/start",
    { imageB64: sourceBuf.toString("base64"), mime: sourceMime },
    // The worker runs one ChatGPT tab at a time, so a start (e.g. a per-image
    // Retry) can wait for a whole 9-image run to finish first.
    45 * 60_000,
  );
  return threadId;
}

export async function generateInChatGPTThread(threadId: string, prompt: string, timeoutMs = 350_000): Promise<string> {
  const { b64 } = await workerPost<{ b64: string }>(
    "/thread/generate",
    { threadId, prompt },
    timeoutMs,
  );
  if (!b64) throw new Error(`chatgpt-worker /thread/generate returned no image`);
  return b64;
}

export async function closeChatGPTThread(threadId: string): Promise<void> {
  await workerPost("/thread/close", { threadId }, 15_000).catch(() => {});
}
