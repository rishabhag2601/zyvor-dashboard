// Video Studio step 1: Claude looks at the product photos and the brief and
// writes the reel's storyboard. Server-only.
//
// Claude never writes code here: it fills in this fixed shape, and the
// Remotion templates in video-studio/ turn it into the video.
import fs from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { USD_TO_INR } from "../videoGen/config";

export const StoryboardSchema = z.object({
  title: z.string(),
  scenes: z
    .array(
      z.object({
        photoIndex: z.number().int().min(0),
        motionPrompt: z.string().min(1),
        durationSec: z.union([z.literal(4), z.literal(6), z.literal(8)]),
        caption: z.string(),
        captionPosition: z.enum(["top", "bottom"]),
      })
    )
    .min(1)
    .max(5),
  offer: z.object({ show: z.boolean(), headline: z.string(), price: z.string(), compareAt: z.string() }),
  cta: z.string(),
});
export type Storyboard = z.infer<typeof StoryboardSchema>;

// The same shape as JSON Schema for structured output.
const JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "scenes", "offer", "cta"],
  properties: {
    title: { type: "string" },
    scenes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["photoIndex", "motionPrompt", "durationSec", "caption", "captionPosition"],
        properties: {
          photoIndex: { type: "integer" },
          motionPrompt: { type: "string" },
          durationSec: { type: "integer", enum: [4, 6, 8] },
          caption: { type: "string" },
          captionPosition: { type: "string", enum: ["top", "bottom"] },
        },
      },
    },
    offer: {
      type: "object",
      additionalProperties: false,
      required: ["show", "headline", "price", "compareAt"],
      properties: { show: { type: "boolean" }, headline: { type: "string" }, price: { type: "string" }, compareAt: { type: "string" } },
    },
    cta: { type: "string" },
  },
} as const;

const SYSTEM = `You plan short product reels for Zyvor (zyvor.fashion), an Indian jewellery and accessories brand for men and women: bracelets, chains, pendants, rings, ear cuffs. Look: dark editorial, graphite and black, silver and brass highlights, premium and confident. Logo: silver serif "ZYVOR", tagline "Wear your power". Every product has a 1 year warranty and is water resistant.

You get product photos (numbered from 0) and a brief from the team. Write a storyboard for one vertical social reel:
- 2 to 4 scenes. Total scene time 12 to 24 seconds unless the brief asks otherwise. Each scene is one clip that Google Veo animates from ONE of the photos (photoIndex).
- motionPrompt: instructions for the video model, in English, 50-90 words. Start from the photo as it is: keep the product exactly as photographed (same shape, colour, finish, engravings, stones) and at its true real-world size. Describe only motion and light: a slow camera push-in, orbit or tilt, light gliding over the metal, a hand slowly turning, fabric moving. Never ask for text, logos, captions, price tags or watermarks in the clip: on-screen text is added afterwards. No fast cuts inside a clip.
- Use different photos for different scenes when there are several; vary the camera move between scenes.
- caption: on-screen text for that scene, 2 to 6 words, in English (or the language the brief asks for), punchy, no hashtags, no emoji. Leave it empty for at most one scene. captionPosition: put it where the photo has empty space, away from the product.
- offer: show it only when the brief gives an offer or a price. Copy the price and the original price exactly as written in the brief (e.g. "₹999"). Never invent a price, discount, percentage or deadline. When there is none, show=false and the three strings empty.
- cta: one short line for the end card, e.g. "Shop at zyvor.fashion".
- title: a short internal name for this reel.`;

let client: Anthropic | null = null;

function mediaType(p: string): "image/png" | "image/webp" | "image/jpeg" {
  return p.endsWith(".png") ? "image/png" : p.endsWith(".webp") ? "image/webp" : "image/jpeg";
}

export async function planStoryboard(photoPaths: string[], brief: string): Promise<{ storyboard: Storyboard; costInr: number }> {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set");
  client ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  photoPaths.forEach((p, i) => {
    content.push({ type: "text", text: `Photo ${i}:` });
    content.push({ type: "image", source: { type: "base64", media_type: mediaType(p), data: fs.readFileSync(p).toString("base64") } });
  });
  content.push({ type: "text", text: `Brief from the team:\n${brief}` });

  const response = await client.beta.messages.create({
    model: "claude-opus-5-5",
    max_tokens: 16000,
    output_config: { effort: "high", format: { type: "json_schema", schema: JSON_SCHEMA } },
    betas: ["server-side-fallback-2026-06-01"],
    fallbacks: [{ model: "claude-opus-4-8" }],
    system: SYSTEM,
    messages: [{ role: "user", content }],
  });
  // Opus 5.5 rates ($4 / $20 per million tokens); a fallback run is priced the same or lower.
  const u = response.usage;
  const usd = ((u.input_tokens + (u.cache_creation_input_tokens ?? 0)) * 4 + (u.cache_read_input_tokens ?? 0) * 0.2 + u.output_tokens * 20) / 1e6;
  const costInr = Math.round(usd * USD_TO_INR * 100) / 100;

  if (response.stop_reason === "refusal") throw new Error("Claude declined to plan this reel");
  if (response.stop_reason === "max_tokens") throw new Error("Claude ran out of output tokens before finishing the storyboard");
  const block = response.content.find((b) => b.type === "text");
  const raw = block && "text" in block ? block.text : "";
  const parsed = StoryboardSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error(`Claude's storyboard did not match the expected shape: ${parsed.error.message}`);
  const sb = parsed.data;
  const bad = sb.scenes.find((s) => s.photoIndex >= photoPaths.length);
  if (bad) throw new Error(`Claude used photo ${bad.photoIndex}, but only ${photoPaths.length} were uploaded`);
  return { storyboard: sb, costInr };
}
