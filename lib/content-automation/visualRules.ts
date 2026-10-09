// Per-brand visual-consistency rules for the Content module's image prompts.
//
// Stored in mainDb Setting `{brand}:content_visual_rules` as JSON with the
// fields below (all optional strings). A brand with no row and no default
// below gets no rules. The rules reach the image model twice:
//   1. Claude is told to write them into every scene prompt it generates
//      (rulesForClaude), and
//   2. code appends a fixed CONSISTENCY LOCK to every scene prompt and to
//      the Zyvor thread preamble (applyConsistencyLock), so a prompt where
//      Claude drifted still carries them.
import { mainDb } from "../db";
import type { Brand } from "./claude";

export interface VisualRules {
  model_description?: string;
  model_clothing?: string;
  background_theme?: string;
  product_realism_rule?: string;
  consistency_notes?: string;
}

const FIELDS: (keyof VisualRules)[] = ["model_description", "model_clothing", "background_theme", "product_realism_rule", "consistency_notes"];

// Rows written before 2026-10-09 called the realism field product_scale_rule.
const LEGACY_FIELDS: Partial<Record<keyof VisualRules, string>> = { product_realism_rule: "product_scale_rule" };

export const settingKey = (brand: Brand) => `${brand}:content_visual_rules`;

// Zyvor's values (owner, 2026-10-08; realism rule replaced 2026-10-09 after
// the earlier "prominent size" rule produced oversized pendants). Towish and
// Shukham have none yet: add a Setting row to give them their own.
export const DEFAULT_VISUAL_RULES: Partial<Record<Brand, VisualRules>> = {
  zyvor: {
    model_description: "the same clean-shaven male model in his early 20s — no beard or facial hair — consistent across all images",
    model_clothing: "plain black t-shirt (when a model is shown)",
    background_theme: "dark, premium, black-themed backgrounds matching Zyvor's dark aesthetic",
    product_realism_rule:
      "render the jewelry at its TRUE REAL-WORLD SIZE and proportion. A pendant is about 1.5–2 inches, worn on a standard men's rope chain — it must look like a normal, wearable necklace sitting proportionally on the chest, NOT oversized or dominating the frame. The pendant should appear realistically small relative to the model's face and body, exactly as a real pendant of that size would look when worn. Keep this same realistic proportion consistent across every image. On product-only shots (no model), show the chain at a natural, wearable length with the pendant proportioned correctly to the chain",
  },
};

// Setting row wins over the default. A malformed row throws rather than
// quietly generating prompts without the brand's rules.
export async function getVisualRules(brand: Brand): Promise<VisualRules> {
  const row = await mainDb.setting.findUnique({ where: { key: settingKey(brand) } });
  if (!row) return DEFAULT_VISUAL_RULES[brand] ?? {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    throw new Error(`Setting ${settingKey(brand)} is not valid JSON`);
  }
  if (!parsed || typeof parsed !== "object") throw new Error(`Setting ${settingKey(brand)} must be a JSON object`);
  const rules: VisualRules = {};
  for (const f of FIELDS) {
    const obj = parsed as Record<string, unknown>;
    const v = obj[f] ?? (LEGACY_FIELDS[f] ? obj[LEGACY_FIELDS[f]!] : undefined);
    if (typeof v === "string" && v.trim()) rules[f] = v.trim();
  }
  return rules;
}

export function hasRules(rules: VisualRules): boolean {
  return FIELDS.some((f) => rules[f]);
}

// Instruction block for the Claude prompt-generation call.
export function rulesForClaude(rules: VisualRules): string {
  if (!hasRules(rules)) return "";
  const lines: string[] = [];
  if (rules.model_description) lines.push(`- MODEL (every scene that shows a person): ${rules.model_description}. Describe the model this way, in these words, in every such prompt, so every shot shows the same person type.`);
  if (rules.model_clothing) lines.push(`- CLOTHING (every scene that shows a person): ${rules.model_clothing}. This replaces any other wardrobe in the shot blueprint or theme (hoodies, shirts, jackets, open collars).`);
  if (rules.background_theme) lines.push(`- BACKGROUND (every scene): ${rules.background_theme}. This replaces any other background in the shot blueprint or theme (pure white, cream, urban daylight, outdoor, golden hour). Product-only shots use a dark surface or dark seamless backdrop.`);
  if (rules.product_realism_rule) lines.push(`- PRODUCT REALISM & SCALE (every scene): ${rules.product_realism_rule}. In every prompt state the product's real-world size (in inches or cm, estimated from the photo) and how big it looks against the wearer or its surroundings (e.g. "about the width of two fingers, resting on the upper chest, small next to the face"). Never describe the product as filling, dominating or being the centre of the frame on a model; the frame is set by the person, and the product stays its real size within it.`);
  if (rules.consistency_notes) lines.push(`- ALSO: ${rules.consistency_notes}`);
  return `BRAND VISUAL CONSISTENCY RULES — HARD REQUIREMENTS. They override the shot blueprint and the selected theme wherever they conflict; keep the blueprint's shot type and purpose, change only what these rules fix. Describe only what IS in the shot: never name what a rule replaced (no "instead of a hoodie", "replacing the white background"), because naming it can make the image model draw it.\n${lines.join("\n")}`;
}

// Fixed text appended to each generated scene prompt.
export function consistencyLock(rules: VisualRules): string {
  if (!hasRules(rules)) return "";
  const parts: string[] = [];
  if (rules.model_description) parts.push(`Model (if a person is shown): ${rules.model_description}.`);
  if (rules.model_clothing) parts.push(`Clothing (if a person is shown): ${rules.model_clothing} only.`);
  if (rules.background_theme) parts.push(`Background: ${rules.background_theme}.`);
  if (rules.product_realism_rule) parts.push(`Product size: ${rules.product_realism_rule}.`);
  if (rules.consistency_notes) parts.push(rules.consistency_notes);
  return `CONSISTENCY LOCK (same for every image in this set): ${parts.join(" ")}`;
}

const PREAMBLE_END = "I will describe each scene one by one. Generate IMAGE 1:";

export function applyConsistencyLock<T extends { scene_prompts?: string[]; thread_preamble?: string }>(result: T, rules: VisualRules): T {
  const lock = consistencyLock(rules);
  if (!lock) return result;
  const scene_prompts = (result.scene_prompts ?? []).map((p) => `${p.trim()}\n\n${lock}`);
  let thread_preamble = result.thread_preamble;
  if (thread_preamble) {
    const block = `\n\n${lock.replace("CONSISTENCY LOCK (same for every image in this set):", "CONSISTENCY LOCK — applies to ALL images in this session, overriding any scene description:")}\n\n`;
    thread_preamble = thread_preamble.includes(PREAMBLE_END)
      ? thread_preamble.replace(PREAMBLE_END, `${block.trimStart()}${PREAMBLE_END}`)
      : `${thread_preamble}${block}`;
  }
  return { ...result, scene_prompts, thread_preamble };
}
