// Content → Video Generation: models, options and prices. The one place to
// change when Google changes Veo pricing. Safe to import from client code.
//
// Rates: Vertex AI pricing page (cloud.google.com/vertex-ai/generative-ai/pricing),
// checked 2026-10-14, USD per second of generated video at 720p/1080p
// (we always request 720p). The INR rate is a fixed estimate, not live.

export const VEO_MODELS = {
  "veo-3.1-fast-generate-001": { label: "Veo 3.1 Fast", usdPerSecAudio: 0.1, usdPerSecSilent: 0.08 },
  "veo-3.1-generate-001": { label: "Veo 3.1", usdPerSecAudio: 0.4, usdPerSecSilent: 0.2 },
} as const;

export type VeoModel = keyof typeof VEO_MODELS;
export const DEFAULT_MODEL: VeoModel = "veo-3.1-fast-generate-001";
export const ASPECT_RATIOS = ["9:16", "16:9"] as const;
export const DURATIONS = [4, 6, 8] as const;
export const RESOLUTION = "720p";

export const USD_TO_INR = 95.3; // open.er-api.com, 2026-10-14
export const PRICES_CHECKED = "2026-10-14";

export function isVeoModel(v: unknown): v is VeoModel {
  return typeof v === "string" && v in VEO_MODELS;
}

export function estimateCostInr(model: VeoModel, durationSec: number, audio: boolean): number {
  const m = VEO_MODELS[model];
  const usd = (audio ? m.usdPerSecAudio : m.usdPerSecSilent) * durationSec;
  return Math.round(usd * USD_TO_INR * 100) / 100;
}

// Starting prompt for a product, editable before generating.
export function suggestPrompt(title: string, productType = ""): string {
  const t = title.trim() || "the product";
  const kind = `${productType} ${title}`.toLowerCase();
  const wearable = /bracelet|ring|chain|pendant|necklace|kada|earring|anklet/.test(kind);
  const watch = /watch/.test(kind);
  const subject = watch
    ? `the ${t} on a model's wrist, the dial catching light as he adjusts his cuff`
    : wearable
      ? `the ${t} worn by a well-dressed model, slow hand movement showing the metal's shine and detail`
      : `the ${t} on a dark stone surface`;
  return [
    `Premium product video for Zyvor, a jewellery and accessories brand. ${subject.charAt(0).toUpperCase()}${subject.slice(1)}.`,
    "Keep the product exactly as in the reference photo: same shape, colour, finish and true real-world size.",
    "Slow cinematic camera push-in, soft directional studio light with warm highlights, shallow depth of field, graphite and brass tones.",
    "No text, no logos, no watermarks.",
  ].join(" ");
}
