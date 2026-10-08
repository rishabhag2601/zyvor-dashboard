import { NextRequest } from "next/server";
import { generateImageB64, editImageB64 } from "@/lib/content-automation/openai";
import {
  chatgptBackendEnabled, generateViaChatGPT,
  startChatGPTThread, generateInChatGPTThread, closeChatGPTThread,
} from "@/lib/content-automation/chatgptWorker";
import { putImage, getImageEntry } from "@/lib/content-automation/imageStore";
import {
  ZYVOR_THREAD_CONTINUATION,
  type ZyvorCategory, type ZyvorGender,
} from "@/lib/content-automation/themes";

export const runtime = "nodejs";
export const maxDuration = 300;

// SSE: GET ?prompts=<JSON array> [&sourceId=] [&brand=] [&category=] [&gender=]
// Emits one event per image as it is ready, then { done: true }.
export async function GET(req: NextRequest) {
  const promptsRaw = req.nextUrl.searchParams.get("prompts") || "[]";
  let prompts: string[] = [];
  try {
    prompts = JSON.parse(promptsRaw);
  } catch {
    return new Response("Invalid prompts param", { status: 400 });
  }

  const brand = req.nextUrl.searchParams.get("brand") || "";
  // sourceIds (JSON array) for pair/set products; legacy single sourceId kept
  const sourceIdsRaw = req.nextUrl.searchParams.get("sourceIds");
  let sourceIds: string[] = [];
  try { sourceIds = sourceIdsRaw ? JSON.parse(sourceIdsRaw) : []; } catch {}
  const sourceId = req.nextUrl.searchParams.get("sourceId");
  if (!sourceIds.length && sourceId) sourceIds = [sourceId];
  const sources = sourceIds
    .map((id) => getImageEntry(id))
    .filter((s): s is NonNullable<ReturnType<typeof getImageEntry>> => s !== null);
  const source = sources[0] ?? null;

  console.log(`[stream] brand=${brand} prompts=${prompts.length} sources=${sources.length} chatgpt=${chatgptBackendEnabled()}`);

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      // SSE comment every 20s: a request queued behind another ChatGPT run
      // can sit silent for many minutes, longer than nginx's read timeout.
      const ping = setInterval(() => { try { controller.enqueue(encoder.encode(": ping\n\n")); } catch {} }, 20_000);

      if (brand === "zyvor" && chatgptBackendEnabled()) {
        // Single-thread mode: one ChatGPT conversation, 6 sequential turns
        const category = (req.nextUrl.searchParams.get("category") || "bracelet") as ZyvorCategory;
        const gender = (req.nextUrl.searchParams.get("gender") || "male") as ZyvorGender;
        const preamble = req.nextUrl.searchParams.get("preamble") || `You are a professional jewelry product photographer. Generate ${prompts.length} SEPARATE INDIVIDUAL images of EXACTLY this ${gender === "male" ? "men's" : "women's"} ${category}. Every image must be 1:1 square ratio (1080x1080px), one image at a time, never a collage. Keep the design identical in every image. I will describe each scene one by one. Generate IMAGE 1:`;
        const continuation = ZYVOR_THREAD_CONTINUATION;

        if (!source) { clearInterval(ping); send({ index: 0, url: null, error: "Source image required for zyvor thread mode" }); send({ done: true }); controller.close(); return; }

        let threadId: string | null = null;
        try {
          threadId = await startChatGPTThread(source.buf, source.mime);
          let consecutiveFailures = 0;
          for (let i = 0; i < prompts.length; i++) {
            const fullPrompt = i === 0
              ? `${preamble}\n${prompts[i]}`
              : `Generate IMAGE ${i + 1}:\n${prompts[i]}${continuation}`;
            try {
              const b64 = await generateInChatGPTThread(threadId, fullPrompt);
              const id = putImage(Buffer.from(b64, "base64"));
              send({ index: i, id, url: `data:image/png;base64,${b64}` });
              consecutiveFailures = 0;
            } catch (err) {
              console.error("[zyvor-thread]", new Date().toISOString(), `image ${i}:`, (err as Error).message);
              send({ index: i, url: null, error: (err as Error).message });
              consecutiveFailures++;
              if (consecutiveFailures >= 2) {
                // Thread is dead (limit hit, refusal loop) — don't burn 5 min per remaining scene
                console.error("[zyvor-thread]", new Date().toISOString(), `aborting after ${consecutiveFailures} consecutive failures at image ${i}`);
                for (let j = i + 1; j < prompts.length; j++) {
                  send({ index: j, url: null, error: "Aborted: two consecutive failures in ChatGPT thread — use per-image retry" });
                }
                break;
              }
            }
          }
        } catch (err) {
          console.error("[zyvor-thread]", new Date().toISOString(), "thread error:", (err as Error).message);
          send({ index: 0, url: null, error: (err as Error).message });
        } finally {
          if (threadId) await closeChatGPTThread(threadId);
        }
      } else {
        // Standard parallel mode (towish / shukham / fallback)
        await Promise.allSettled(
          prompts.map(async (prompt, i) => {
            try {
              let b64: string;
              if (chatgptBackendEnabled()) {
                if (!sources.length) throw new Error("ChatGPT backend needs the source product photo (img2img)");
                b64 = await generateViaChatGPT(sources, prompt);
              } else {
                b64 = source
                  ? await editImageB64(source.buf, source.mime, prompt)
                  : await generateImageB64(prompt);
              }
              const id = putImage(Buffer.from(b64, "base64"));
              send({ index: i, id, url: `data:image/png;base64,${b64}` });
            } catch (err) {
              console.error("[content-automation]", new Date().toISOString(), `stream image ${i}:`, (err as Error).message);
              send({ index: i, url: null, error: (err as Error).message });
            }
          })
        );
      }

      clearInterval(ping);
      send({ done: true });
      controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
