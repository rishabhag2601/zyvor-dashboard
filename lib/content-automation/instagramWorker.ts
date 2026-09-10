const WORKER_URL = process.env.INSTAGRAM_WORKER_URL || "http://127.0.0.1:8090";

export function instagramWorkerEnabled(): boolean {
  return !!process.env.INSTAGRAM_WORKER_URL || true;
}

export async function postViaInstagram(
  imageB64: string,
  mime: string,
  caption: string,
  timeoutMs = 130_000
): Promise<{ success: boolean }> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${WORKER_URL}/post`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imageB64, mime, caption }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const { error } = await res.json().catch(() => ({ error: `worker HTTP ${res.status}` }));
      throw new Error(`instagram-worker: ${error}`);
    }
    return await res.json();
  } catch (err) {
    if ((err as Error).name === "AbortError") throw new Error("instagram-worker timed out");
    throw err;
  } finally {
    clearTimeout(t);
  }
}
