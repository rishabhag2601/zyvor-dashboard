import OpenAI, { toFile } from "openai";
import sharp from "sharp";

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// gpt-image-1 max square is 1024x1024; upscale to the requested 1536x1536.
const TARGET = 1536;

export interface GeneratedImage {
  index: number;
  url: string | null; // data URL (data:image/png;base64,...) on success
  error?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function upscaleTo1536(b64: string): Promise<string> {
  const buf = Buffer.from(b64, "base64");
  const out = await sharp(buf)
    .resize(TARGET, TARGET, { fit: "cover", kernel: "lanczos3" })
    .png()
    .toBuffer();
  return out.toString("base64");
}

// Generate a single image (square), upscaled to 1536x1536. Returns raw base64 PNG.
export async function generateImageB64(prompt: string): Promise<string> {
  const response = await client.images.generate({
    model: "gpt-image-1",
    prompt,
    size: "1024x1024", // square — upscaled to 1536x1536 below
    quality: "high",
    n: 1,
  });
  const b64 = response.data?.[0]?.b64_json;
  if (!b64) throw new Error("gpt-image-1 returned no image data");
  return upscaleTo1536(b64);
}

// Convenience wrapper returning a data URL.
export async function generateImage(prompt: string): Promise<string> {
  return `data:image/png;base64,${await generateImageB64(prompt)}`;
}

// Image-to-image: use the uploaded product photo as reference so the rendered
// product is the SAME product, only the scene/background changes. Returns base64 PNG.
export async function editImageB64(
  sourceBuf: Buffer,
  sourceMime: string,
  prompt: string
): Promise<string> {
  const ext = sourceMime.includes("png") ? "png" : sourceMime.includes("webp") ? "webp" : "jpg";
  const file = await toFile(sourceBuf, `source.${ext}`, { type: sourceMime });
  const response = await client.images.edit({
    model: "gpt-image-1",
    image: file,
    prompt,
    size: "1024x1024", // square — upscaled to 1536x1536 below
    quality: "high",
    n: 1,
  });
  const b64 = response.data?.[0]?.b64_json;
  if (!b64) throw new Error("gpt-image-1 edit returned no image data");
  return upscaleTo1536(b64);
}

// Generate all images sequentially (1s spacing). Partial failures yield { url: null, error }.
export async function generateImages(prompts: string[]): Promise<GeneratedImage[]> {
  const out: GeneratedImage[] = [];
  for (let i = 0; i < prompts.length; i++) {
    try {
      const url = await generateImage(prompts[i]);
      out.push({ index: i, url });
    } catch (err) {
      console.error("[content-automation]", new Date().toISOString(), `image ${i} failed:`, (err as Error).message);
      out.push({ index: i, url: null, error: (err as Error).message });
    }
    if (i < prompts.length - 1) await sleep(1000);
  }
  return out;
}
