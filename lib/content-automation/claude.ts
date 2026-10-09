import Anthropic from "@anthropic-ai/sdk";
import { applyConsistencyLock, getVisualRules, rulesForClaude } from "./visualRules";
import {
  SHUKHAM_THEMES, TOWISH_THEMES, ZYVOR_THEMES,
  type PromptTheme, type TowishPromptTheme, type ZyvorCategory, type ZyvorGender, type ZyvorTheme,
} from "./themes";

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

export type Brand = "towish" | "shukham" | "zyvor";
export type { PromptTheme, TowishPromptTheme, ZyvorCategory, ZyvorGender, ZyvorTheme } from "./themes";
export { SHUKHAM_THEMES, TOWISH_THEMES, ZYVOR_CATEGORIES, ZYVOR_THEMES, ZYVOR_THREAD_CONTINUATION } from "./themes";

export interface AnalysisResult {
  product_name: string;
  description_html: string;
  suggested_collection: string;
  suggested_price: string;
  product_dna?: string;
  scene_prompts: string[];
  scene_labels: string[];
  video_prompt: string;
  thread_preamble?: string;
}

const BRAND_CONTEXT: Record<"towish" | "shukham", string> = {
  towish: `Brand: ToWish (towish.in) — premium Indian handcrafted home decor D2C brand.
Products: round ottomans (₹1,999–₹3,499), cubical poufs, chopping/serving boards.
Aesthetic: vibrant ethnic Indian patterns — Rajasthani, Mughal, floral motifs, premium upholstery.
Target customer: urban Indian homemakers aged 25–45.
Tone: aspirational, warm, lifestyle-forward.
Collections available: Ottomans - All, Warli Ottomans, Premium Ottomans, Chopping Board, Premium Teak Wood Chopping Board, Home Decor, Couple Gifts.
SCENE ENVIRONMENTS (use ONLY these for image prompts): modern Indian living rooms, styled home interiors, dining areas, bedroom corners, balconies, flat-lay on hardwood or marble floors, coffee table setups, well-lit home studio sweeps. NEVER use temples, spiritual settings, puja rooms, or religious imagery.`,

  shukham: `Brand: Shukham (shukham.com) — spiritual and astrology products D2C brand.
Products: Nazarbattu, evil eye items, malas, bracelets, murtis/idols, incense, dhoop, yantras, puja thalis, combo kits.
Aesthetic: gold, crimson, sacred geometry, devotional imagery, auspicious symbols.
Target customer: spiritually inclined Indian households, devotees, gift buyers.
Tone: auspicious, devotional, trust-building, sacred.
Collections available: Nazarbattu & Evil Eye, Mala & Bracelets, Murtis & Idols, Incense & Dhoop, Yantra & Vastu, Puja Thali, Combo Kits.
SCENE ENVIRONMENTS (use ONLY these for image prompts): puja rooms, meditation corners, altar setups, wooden prayer surfaces, marigold and diya arrangements, saffron or deep crimson fabric backgrounds, spiritual gift packaging setups, incense smoke backdrops. NEVER use generic home decor, living room furniture, or non-spiritual lifestyle settings.`,
};

export const BRAND_COLLECTIONS: Record<Brand, string[]> = {
  towish: ["Ottomans - All", "Warli Ottomans", "Premium Ottomans", "Chopping Board", "Premium Teak Wood Chopping Board", "Home Decor", "Couple Gifts"],
  shukham: [
    "Nazarbattu & Evil Eye",
    "Mala & Bracelets",
    "Murtis & Idols",
    "Incense & Dhoop",
    "Yantra & Vastu",
    "Puja Thali",
    "Combo Kits",
  ],
  // Fallback only: the page sends the live Shopify list. Matches the store as of 2026-10-08.
  zyvor: ["Bracelets", "Chains & Necklaces", "Pendants", "Rings", "ear cuff", "Best Sellers", "all men", "For Your Loved One"],
};

const SYSTEM_PROMPT = `You are a Shopify product content expert and AI image prompt engineer for Indian D2C brands.
The downstream image model (gpt-image-1) is TEXT-ONLY — it never sees the source photo. Therefore the ONLY way the rendered product matches the real product is if every scene prompt carries an exhaustive, technical description of the exact product. Vague prompts produce a different product. Your job is to make the product render IDENTICALLY across all 5 scenes.

First, internally derive the product's "PRODUCT DNA" from the image — an exact technical spec:
- Product type and silhouette/shape, with proportions and approximate dimensions.
- Every color, named precisely AND with an approximate HEX value (e.g. "deep maroon #6E1A2B", "antique gold #C9A227").
- The exact pattern/motif: name it, describe its layout, repeat, scale, and placement (e.g. "Rajasthani floral paisley in mirror-work, radial layout on the top panel, plain gusset sides").
- Material(s) and texture/weave (e.g. "handwoven cotton dhurrie upholstery, visible warp threads, matte finish").
- Construction details: piping, stitching, seams, buttons/tufting, zips, trims, legs/base, hardware/finish.
- Any distinctive feature that identifies THIS specific product.

Return ONLY a valid JSON object with these exact keys — no preamble, no markdown fences, pure JSON:

{
  "product_name": "concise SEO-optimized product title with brand-relevant keywords",
  "description_html": "3-paragraph HTML product description using <p> tags only. Cover: what it is + key visual features, materials + craftsmanship, use cases + gifting angle. No markdown, no <h> tags. CRITICAL: write in consumer-friendly language only — NO hex color codes, NO technical specs, NO measurements, NO product DNA content. Describe colors by name (e.g. 'deep navy blue', 'antique gold') not hex values.",
  "suggested_collection": "exact collection name from the brand's available collections",
  "suggested_price": "price in INR digits only e.g. 2499",
  "product_dna": "one dense paragraph: the full technical PRODUCT DNA described above, reusable as the product anchor",
  "scene_prompts": [
    "Scene 1: Studio clean",
    "Scene 2: Lifestyle setting",
    "Scene 3: Festive or occasion setting",
    "Scene 4: Detail or texture closeup",
    "Scene 5: Outdoor or alternate room",
    "Scene 6: Product callout infographic — see Scene 6 rules below"
  ],
  "scene_labels": ["Studio Clean", "Lifestyle Setting", "Festive Setting", "Detail Closeup", "Alternate Room", "Trust & Quality"],
  "video_prompt": "Gemini Veo paragraph prompt"
}

FOR BOTH BRANDS: generate all 6 scene_prompts and 6 scene_labels. Scene 6 is always the "Trust & Quality" product callout infographic — see Scene 6 rules below (adapted per brand).

IMPORTANT: The image model is run in IMAGE-TO-IMAGE (edit) mode with the uploaded product photo supplied as the reference. So each scene prompt must INSTRUCT it to keep that exact reference product unchanged and only change the scene — do NOT re-describe the whole product_dna in every prompt (that bloats output). Keep each scene prompt to roughly 80-130 words.

ULTRA-HYPER-REALISTIC MANDATE: Every scene prompt (1–5) MUST contain the exact phrase "ultra-hyper-realistic photorealistic commercial product photograph" and MUST reference the selected visual theme by name/mood. This is non-negotiable. The selected theme drives the ENTIRE scene aesthetic — lighting, surface, props, mood, color palette — every single element must reinforce the theme.

SCENE PROMPT RULES (all 5 scene prompts 1–5 MUST follow these, in this order):
CRITICAL: Each prompt MUST be visibly different from the others FROM THE VERY FIRST WORDS. Do NOT open all five with the same boilerplate sentence — the reference image already locks the product, so the text does not need a long "keep exact product" wall. Lead with the scene. The opening clause of each of the 5 prompts must be distinct.
BRAND SCENE CONSTRAINT: You MUST use ONLY the SCENE ENVIRONMENTS listed in the brand context above. Never mix environments across brand niches — a home decor brand must NEVER show spiritual/temple settings; a spiritual brand must NEVER show generic home decor lifestyle.
1. START with the distinct SCENE/ENVIRONMENT for THIS image — chosen strictly from the brand's allowed environments: a vivid, specific setting, props, surface, mood and time of day. All 5 must be completely different environments within the brand's niche. This scene description is the FIRST sentence and must differ substantially across all 5.
2. Then ONE short product-lock sentence (keep it brief — the reference photo does the heavy lifting): "Keep the product identical to the reference image — same design, colours, pattern, shape, proportions and material; change only the surroundings." You may name the single most identifying feature in one short clause.
3. Product size and proportion: state the product's real-world size (estimate it from the photo, in inches or cm) and how big it looks next to the people, furniture or props in the shot (e.g. "a 12-inch cushion, about half the width of the armchair seat"; "a 4-inch idol, smaller than the brass diya beside it"). The product must look exactly as big as the real object would in that setting — never enlarged to fill the frame, never shrunk to a speck — and keep the same true-to-life scale in scenes 1–5. Also state the camera distance. If BRAND VISUAL CONSISTENCY RULES are given in the brand context, write their model, clothing, background and product-realism wording into every prompt; they override the theme where they conflict.
3b. Technical camera spec, varied per scene: lighting in Kelvin (e.g. "soft diffused daylight at 5600K"), camera angle (e.g. "eye-level 45-degree hero angle"), lens focal length (e.g. "85mm prime"), aperture/DOF (e.g. "f/2.8 shallow depth of field"). Vary these meaningfully between scenes.
4. Then: "Create ultra-hyper-realistic photorealistic commercial product photograph, 1536x1536px square, [brand name] aesthetic, the product is the hero — sharp focus, clearly visible, shown at its true real-world size and proportion relative to its surroundings, never enlarged, no distortion."
5. End every prompt with: "physically based materials, true-to-life texture, accurate color, 8K, tack-sharp focus, no added text or watermark, professional commercial photography."
6. Keep each scene prompt roughly 80-130 words. The scene sentence (rule 1) must be the longest, most detailed part — that is what makes the 5 images different.

SCENE 6 RULES ("Trust & Quality" infographic — BOTH BRANDS):
This is a product callout / feature annotation image — NOT a lifestyle scene.
1. Pure white or very soft warm cream background (#FFFAF3). The product is centered and large, shot straight-on at eye level, fully visible, no cropping.
2. Surround the product with 4–6 clean annotation arrows (thin elegant lines with circular arrowheads, gold #C9A227 color) pointing to specific product features. Each arrow must be accompanied by a short bold label in crisp dark text (e.g. "100% Handmade", "Pure Brass", "Energised by Vedic Rituals", "BIS Hallmarked", "Premium Grade Material", "Loved by 10,000+ Families"). Choose labels that match THIS product's actual material and use case.
3. Top-center: bold heading text "Why Choose [product name]?" in dark charcoal.
4. Bottom area: 3 small trust badge icons in a row — a checkmark shield ("Quality Certified"), a hand-holding-heart ("Handcrafted"), and a star rosette ("5★ Trusted"). Each badge has a 2-word label beneath it in small caps.
5. For ToWish: annotation arrows in brand indigo (#7F77DD). For Shukham: annotation arrows in gold (#C9A227).
6. Overall: premium e-commerce infographic aesthetic — clean, airy, high-trust, editorial. No busy background, no clutter.
7. End this prompt (ONLY this prompt, not the others) with: "professional product infographic photography, crisp text overlays, annotation arrows, clean e-commerce layout, 1536x1536px, 8K sharpness."
Do NOT end Scene 6 with the standard "no added text or watermark" rule — text IS required here.

VIDEO PROMPT RULES:
- Must start with: "Make a video of..."
- Reference the same product briefly (do not restate full product_dna), then add: "ultra-hyper-realistic, photorealistic, true-to-life materials, keep the product's design/colors/pattern identical, no redesign."
- Single continuous cinematic shot — no cuts, no transitions.
- Name a specific cinema camera (e.g. ARRI Alexa 35, RED V-RAPTOR, Sony VENICE 2).
- Specify lens (e.g. 35mm Zeiss Master Prime, 50mm Leica Summilux).
- Specify camera movement (slow dolly-in, gentle arc pan, floating crane descent).
- Include color temperature in Kelvin and mood.
- Target: 8-10 seconds, 24fps cinematic.`;

type MediaType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

function normalizeMime(mime: string): MediaType {
  if (mime === "image/jpg") return "image/jpeg";
  if (["image/jpeg", "image/png", "image/gif", "image/webp"].includes(mime)) return mime as MediaType;
  return "image/jpeg";
}

const ZYVOR_SYSTEM_PROMPT = `You are a fashion jewelry content director and ChatGPT prompt engineer for Zyvor.Fashion — a premium Indian D2C fashion jewelry brand.

You receive: a product image, category, gender, a selected visual theme, and a 9-SCENE SHOT BLUEPRINT for the category.

Your job:
1. Analyze the jewelry image in extreme detail — catalog every visual element.
2. Write product copy (name, description, collection, price).
3. Write a ChatGPT thread_preamble: the opening message sent to ChatGPT alongside the product photo to set up a 9-image generation session.
4. Write 9 scene-specific prompts for that ChatGPT session, following the SHOT BLUEPRINT scene-for-scene.

THREAD PREAMBLE RULES:
- Open with: "You are a professional jewelry product photographer. I am giving you an image of a specific [gender adjective] [product]. Your task is to generate 9 SEPARATE INDIVIDUAL images of EXACTLY this [product]."
- State model requirement: ALL models in every image must be [gender] — fair-skinned, fit, well-groomed — and the SAME model type in every image (same age range, same facial hair, same build, same clothing). If BRAND VISUAL CONSISTENCY RULES are given, write the model, clothing, background and product-realism rules into the preamble word for word as hard requirements for the whole session
- CRITICAL FORMAT INSTRUCTION block: generate each image ONE BY ONE separately; every image 1:1 square ratio (1080x1080px); do NOT combine multiple shots into a single image or collage; generate Image 1 first, wait, then Image 2, and so on
- CRITICAL DESIGN INSTRUCTION block: analyze the uploaded product pixel by pixel; every design element (metal finish, texture, shape, pattern, engravings, stones, settings, dimensions, proportions) must remain 100% identical in every single image; do not alter, simplify, add, or remove any design element under any circumstance; the product must look like a perfect photographic reproduction in every shot
- Include a PRODUCT DNA section: an exhaustive technical spec of the product (metal, finish, stones, shape, mechanism, dimensions, all design details) so ChatGPT knows what to preserve. Dimensions are REAL-WORLD estimates in inches and mm (e.g. pendant about 1.75 in / 45mm tall, rope chain about 3mm thick and 22 in long); fashion jewelry is small, so never estimate a pendant over 2.5 in unless the photo clearly shows a statement piece
- Include a TRUE SIZE block: every image shows the product at its real-world size from the PRODUCT DNA. On a model it is a normal, wearable piece in proportion to the face, neck, chest or hand (a 1.5–2 in pendant is roughly the width of two fingers and much smaller than the face). Close framing must never make the product look bigger than it is on the body. Product-only shots show the chain at a natural wearable length with the pendant in correct proportion to it
- STRICT RULES list (numbered): 9 separate individual images, NOT a collage or grid; every image 1:1 square 1080x1080px; one image at a time in order; product design pixel-perfect identical; do not change proportions, pattern, or finish; do not simplify engravings or texture; do not change stone color, size, or setting; do not add or remove any design element; ALL models [gender], fair-skinned, fit/well-groomed; photorealistic commercial photography quality; 4K ultra sharp; no text, no watermarks, no logos, no borders, no frames; if design accuracy cannot be maintained, do not generate the image and notify me
- Include the CATEGORY-SPECIFIC REMINDERS provided, adapted to what is actually visible in this product's photo
- End with exactly: "I will describe each scene one by one. Generate IMAGE 1:"

SCENE PROMPT RULES (exactly 9 prompts):
- Follow the SHOT BLUEPRINT scene-for-scene, in order — same shot type, same purpose. The blueprint takes precedence over the theme; use the theme's aesthetic only to fill styling details the blueprint leaves open
- Each prompt is ONE scene description sent as a single ChatGPT turn
- Each prompt MUST start with "[1:1 square ratio]"
- Never leave a visual choice to the image model: unstated details are what drift between images (a different face, a beard, a hoodie, a white backdrop, a tiny product). After the "[1:1 square ratio]" tag, every prompt spells out each of these, in this order, as labelled sentences:
  SHOT: the blueprint's shot type and camera angle.
  MODEL: the model's description (age range, facial hair, build, skin tone, expression and pose), or "No model — product only".
  CLOTHING: exactly what the model wears, or "None" for product-only shots.
  BACKGROUND: backdrop and surface, with colour and material.
  LIGHTING: light type, direction and mood.
  PRODUCT SIZE: the product's real-world size from the PRODUCT DNA (e.g. "the 1.75-inch pendant") and how big it looks against the wearer or its surroundings. Model shots: compare it with the body (e.g. "rests on the upper chest at the breastbone, about the width of two fingers, clearly smaller than the model's chin"). Product-only shots: compare it with the chain and props (e.g. "the chain laid at its full 22-inch length, the pendant small in proportion to it"). Never write that the product fills, dominates or is enlarged in the frame; the frame is set by the person or the props, and the product keeps its real size inside it. The Scene 3 macro detail shot is the one exception: it is a labelled close-up of the product alone, with no person or reference object.
  FRAMING: camera distance and crop.
  PROPS: what else is in frame, or "None".
- Keep MODEL, CLOTHING, BACKGROUND family, LIGHTING style and the product's TRUE-TO-LIFE SIZE consistent across all 9 prompts; the scenes differ in shot type, pose, angle, surface and props
- If BRAND VISUAL CONSISTENCY RULES are given, they override the shot blueprint and theme wherever they conflict, and their model, clothing, background and product-realism wording appears in every prompt
- Do NOT re-describe the product itself (ChatGPT has the photo and the preamble)
- 90–150 words per prompt
- Adapt pose and props to the [gender] model and the specific product category

Return ONLY valid JSON — no preamble, no markdown fences:
{
  "product_name": "concise SEO-optimized jewelry title with metal/stone/style keywords",
  "description_html": "3-paragraph HTML using <p> tags only. Cover: what it is + key visual features, materials + craftsmanship, gifting angle + occasions. Consumer-friendly language, no hex codes, colors by name only.",
  "suggested_collection": "exact name from the collections listed in the user message",
  "suggested_price": "price in INR digits only e.g. 1299",
  "product_dna": "one dense paragraph: exhaustive technical spec of this specific product",
  "thread_preamble": "full ChatGPT preamble text ending with 'I will describe each scene one by one. Generate IMAGE 1:'",
  "scene_labels": ["Label 1", "Label 2", "Label 3", "Label 4", "Label 5", "Label 6", "Label 7", "Label 8", "Label 9"],
  "scene_prompts": ["scene 1 description", "scene 2...", "scene 3...", "scene 4...", "scene 5...", "scene 6...", "scene 7...", "scene 8...", "scene 9..."]
}`;

// 9-shot blueprint per category — same funnel structure everywhere:
// listing → unboxing → macro → 4 model shots → velvet display → lifestyle flat lay.
// The ring blueprint is the reference set (user-tested); others are adaptations.
const ZYVOR_SCENE_BLUEPRINTS: Record<ZyvorCategory, string> = {
  ring: `SCENE 1 — White Background Flat Lay Shot: the ring placed flat on a pure white seamless background, shot from directly above. Studio softbox lighting, no shadows, ultra sharp focus on every surface detail, engraving, and metal finish. This is the MAIN listing image — clean, simple, instantly clear product shot. Commercial jewelry catalog photography style, 4K.
SCENE 2 — Premium Gift Box Unboxing Shot: the ring sitting inside a partially open premium matte black gift box with a black velvet cushion insert, lid slightly open at an angle revealing the ring nestled inside. Slight elevated angle, soft dramatic side lighting, dark moody surface underneath. Ring clearly visible and in sharp focus. Premium unboxing aesthetic — gift-worthiness and quality packaging. Dark neutral background.
SCENE 3 — Ring Detail Macro Shot: extreme macro close-up of the ring face showing engraving, surface pattern, stone setting (if any), and metal finish in razor sharp detail. Ring light on pure white background. Every micro detail — brushed texture, polished edge, engraved line — clearly visible. Builds buyer trust in craftsmanship.
SCENE 4 — Model Hand Shot (Clean, Trust-Building): a well-groomed [gender] model wearing the ring on the ring finger, hand resting naturally on a dark matte black surface, slight side angle. Simple fitted black t-shirt sleeve visible. Dark matte background, soft dramatic studio lighting, ring in razor sharp focus, shallow depth of field. Luxury jewelry campaign aesthetic — shows real scale and fit.
SCENE 5 — Gen Z Streetwear Hand Shot: [gender] model with trendy Gen Z styling — oversized hoodie sleeve visible, modern relaxed hand pose, confident casual energy, ring clearly on finger. Soft natural daylight, softly blurred urban or neutral background, ring in sharp focus. Appeals to younger buyers on Instagram and Reels.
SCENE 6 — Model Hand with Subtle Minimal Tattoo: [gender] model wearing the ring, with a small minimalist fine-line tattoo visible on the hand or fingers (small symbol, roman numeral, geometric shape, or botanical). Soft natural daylight, dark neutral background, relaxed natural hand pose. Ring in razor sharp focus; tattoo stays small, minimal, fine-line only — edgy aesthetic without overpowering the ring.
SCENE 7 — Serious Editorial Hand Shot (Premium Positioning): [gender] model shot from chest to hand level, hand resting on dark leather or dark stone, fingers slightly curled, ring clearly visible at its true size on the finger. Fitted black or charcoal shirt sleeve. Dramatic studio side lighting with deep shadow contrast, dark neutral background. High-fashion editorial jewelry campaign aesthetic — premium and serious, not cheap.
SCENE 8 — Velvet Display Shot (Luxury Feel): the ring upright or flat on rich dark navy or black velvet, fabric texture clearly visible around it. Soft dramatic side lighting creating gentle velvet shadows, highlighting metal finish and engraving detail. Luxury jewelry display aesthetic, editorial catalog style.
SCENE 9 — Lifestyle Flat Lay with Props (Aspirational Context): the ring on dark brushed slate or black marble alongside minimal luxury props matched to the model gender (e.g. matte black mechanical watch, folded dark leather wallet, dark folded cloth). Top down shot, soft dramatic moody lighting, ring the clear focal point. Luxury accessories editorial style — buyer imagines it in their everyday style.`,
  bracelet: `SCENE 1 — White Background Flat Lay Shot: the bracelet arranged in a natural circle on a pure white seamless background, shot from directly above. Studio softbox lighting, no shadows, ultra sharp focus on links/beads/cord and clasp. MAIN listing image — clean commercial catalog style.
SCENE 2 — Premium Gift Box Unboxing Shot: the bracelet coiled inside a partially open premium matte black gift box with velvet cushion insert, lid slightly open. Slight elevated angle, soft dramatic side lighting, dark moody surface. Premium unboxing aesthetic.
SCENE 3 — Detail Macro Shot: extreme macro close-up of the bracelet's signature section — clasp, centerpiece, bead texture, or link pattern — in razor sharp detail on pure white. Builds trust in craftsmanship.
SCENE 4 — Model Wrist Shot (Clean, Trust-Building): well-groomed [gender] model wearing the bracelet, wrist resting naturally on a dark matte surface, slight side angle, fitted black sleeve pushed up. Dark background, soft dramatic studio lighting, shallow depth of field. Shows real scale and fit.
SCENE 5 — Gen Z Streetwear Wrist Shot: [gender] model with Gen Z styling — oversized hoodie sleeve pushed up, relaxed confident pose, bracelet clearly visible. Soft natural daylight, blurred urban background. Social-native energy.
SCENE 6 — Model Wrist with Subtle Minimal Tattoo: [gender] model wearing the bracelet with a small fine-line tattoo visible on the forearm or wrist. Soft daylight, dark neutral background, relaxed pose. Bracelet in sharp focus; tattoo small and minimal.
SCENE 7 — Serious Editorial Shot (Premium Positioning): [gender] model chest-to-hand framing, wrist over dark leather or stone, bracelet clearly visible at its true size on the wrist. Charcoal or black wardrobe, dramatic side lighting, deep shadow contrast. High-fashion editorial aesthetic.
SCENE 8 — Velvet Display Shot (Luxury Feel): the bracelet draped across rich dark navy or black velvet, fabric texture visible, soft side lighting highlighting the metal/bead finish. Luxury display aesthetic.
SCENE 9 — Lifestyle Flat Lay with Props (Aspirational Context): the bracelet on dark slate or black marble with minimal luxury props matched to the model gender (watch, wallet, sunglasses / silk scarf, perfume). Top down, moody lighting, bracelet the focal point.`,
  pendant: `SCENE 1 — White Background Flat Lay Shot: the pendant necklace laid with chain elegantly arranged on pure white seamless background, shot from directly above. Studio softbox lighting, no shadows, ultra sharp focus on pendant face and chain links. MAIN listing image — commercial catalog style.
SCENE 2 — Premium Gift Box Unboxing Shot: the pendant displayed inside a partially open premium matte black gift box with velvet insert, chain neatly arranged, lid slightly open. Slight elevated angle, soft dramatic side lighting. Premium unboxing aesthetic.
SCENE 3 — Pendant Detail Macro Shot: extreme macro close-up of the pendant face — engraving, stone setting, surface finish, bail — in razor sharp detail on pure white. Builds trust in craftsmanship.
SCENE 4 — Model Neck Shot (Clean, Trust-Building): well-groomed [gender] model wearing the pendant, framed collarbone to chin, simple fitted black crew-neck. Dark background, soft dramatic studio lighting, pendant in razor sharp focus at natural drop height. Shows real scale and drop length.
SCENE 5 — Gen Z Streetwear Shot: [gender] model with Gen Z styling — pendant worn over or against an oversized hoodie or open-collar streetwear layer, relaxed confident energy. Soft natural daylight, blurred urban background. Social-native aesthetic.
SCENE 6 — Model with Subtle Minimal Tattoo: [gender] model wearing the pendant with a small fine-line tattoo visible on the neck, collarbone, or hand touching the chain. Soft daylight, dark neutral background. Pendant in sharp focus; tattoo small and minimal.
SCENE 7 — Serious Editorial Shot (Premium Positioning): [gender] model shot chest-up, black or charcoal shirt slightly open at the collar, pendant clearly visible at its true size on the chest. Dramatic side lighting, deep shadow contrast, dark background. High-fashion editorial campaign aesthetic.
SCENE 8 — Velvet Display Shot (Luxury Feel): the pendant on rich dark navy or black velvet, chain in a gentle S-curve, fabric texture visible. Soft side lighting highlighting pendant detail. Luxury display aesthetic.
SCENE 9 — Lifestyle Flat Lay with Props (Aspirational Context): the pendant necklace on dark slate or black marble with minimal luxury props matched to the model gender. Top down, moody lighting, pendant the focal point.`,
  earrings: `SCENE 1 — White Background Flat Lay Shot: the earring pair placed symmetrically on pure white seamless background, shot from directly above. Studio softbox lighting, no shadows, ultra sharp focus on both pieces. MAIN listing image — commercial catalog style.
SCENE 2 — Premium Gift Box Unboxing Shot: the pair mounted inside a partially open premium matte black gift box with velvet insert, lid slightly open. Slight elevated angle, soft dramatic side lighting. Premium unboxing aesthetic.
SCENE 3 — Earring Detail Macro Shot: extreme macro close-up of one earring — stone setting, metalwork, post/hook detail, surface finish — in razor sharp detail on pure white. Builds trust in craftsmanship.
SCENE 4 — Model Ear Shot (Clean, Trust-Building): well-groomed [gender] model wearing the earring, tight profile framing of ear and jawline, hair styled away from the ear. Dark background, soft dramatic studio lighting, earring in razor sharp focus. Shows real scale on the ear.
SCENE 5 — Gen Z Streetwear Shot: [gender] model with Gen Z styling — earring visible in a candid three-quarter head shot, streetwear layers, relaxed confident energy. Soft natural daylight, blurred urban background. Social-native aesthetic.
SCENE 6 — Model with Subtle Minimal Tattoo: [gender] model wearing the earring with a small fine-line tattoo visible behind the ear or on the neck. Soft daylight, dark neutral background. Earring in sharp focus; tattoo small and minimal.
SCENE 7 — Serious Editorial Profile Shot (Premium Positioning): [gender] model in dramatic profile, dark wardrobe, earring clearly visible at its true size on the ear, against deep shadow contrast side lighting. High-fashion editorial campaign aesthetic.
SCENE 8 — Velvet Display Shot (Luxury Feel): the pair on rich dark navy or black velvet, one upright against a subtle riser if the design allows, fabric texture visible. Soft side lighting. Luxury display aesthetic.
SCENE 9 — Lifestyle Flat Lay with Props (Aspirational Context): the pair on dark slate or black marble with minimal luxury props matched to the model gender. Top down, moody lighting, earrings the focal point.`,
};

const ZYVOR_CATEGORY_REMINDERS: Record<ZyvorCategory, string> = {
  ring: `- If it is a SIGNET RING — face engraving must be identical in sharpness and detail in every image
- If it is a STONE RING — stone color, cut, and setting must match original exactly, no color shift
- If it is a BAND RING — brushed or polished finish must remain consistent across all images
- If it is a TUNGSTEN RING — dark gunmetal finish must not shift to silver or chrome in any image
- If it is a PATTERNED RING — every groove and line must repeat identically across all 9 images
- Metal finish must not shift tone across images
- Ring must look the same size and proportion in every shot`,
  bracelet: `- Link shape, bead count/size, or cord braid pattern must repeat identically in every image
- Clasp type and any centerpiece/charm must match the original exactly
- Chain/cord thickness and bracelet proportions must not change
- Metal or bead finish must not shift tone across images`,
  pendant: `- Pendant shape, engraving, and any stone must match the original exactly, no color shift
- Chain style, link pattern, and apparent length must stay consistent in every image
- Bail and clasp details must not change
- Metal finish must not shift tone across images
- Pendant must stay its real size (from the PRODUCT DNA) in every image: a normal wearable pendant on the chest, never oversized`,
  earrings: `- Both earrings must be perfectly identical mirror pieces in every image
- Stud/hoop/drop shape and size must match the original exactly
- Stone color, cut, and setting must not shift
- Post, hook, or clasp mechanism must not change
- Metal finish must not shift tone across images`,
};

export async function analyzeZyvorProduct(
  imageBase64: string,
  mimeType: string,
  category: ZyvorCategory,
  gender: ZyvorGender,
  theme: ZyvorTheme,
  liveCollections: string[] = [],
): Promise<AnalysisResult> {
  const selectedTheme = ZYVOR_THEMES[theme];
  const collectionList = liveCollections.length ? liveCollections : BRAND_COLLECTIONS.zyvor;
  const visualRules = await getVisualRules("zyvor");
  const rulesBlock = rulesForClaude(visualRules);
  const userContent: Anthropic.MessageParam["content"] = [
    { type: "image", source: { type: "base64", media_type: normalizeMime(mimeType), data: imageBase64 } },
  ];
  const genderSpec = gender === "male"
    ? "MALE — fair-skinned men with a fit, well-groomed build"
    : "FEMALE — fair-skinned women with an elegant, well-groomed look";
  userContent.push({
    type: "text",
    text: `Analyze this ${gender === "male" ? "men's" : "women's"} ${category}.

Model requirement: ALL models in every image must be ${genderSpec}.

Selected visual theme: "${selectedTheme.label}" — ${selectedTheme.description}
Photography aesthetic: ${selectedTheme.scenery}

9-SCENE SHOT BLUEPRINT (follow scene-for-scene, in order):
${ZYVOR_SCENE_BLUEPRINTS[category]}

CATEGORY-SPECIFIC REMINDERS (include in the thread_preamble, adapted to this product):
${ZYVOR_CATEGORY_REMINDERS[category]}

Collections available (suggested_collection must be one of these, spelled exactly): ${collectionList.join(", ")}.
${rulesBlock ? `
${rulesBlock}
` : ""}
Generate all JSON fields. The thread_preamble must use the product image to write a precise product DNA, and the 9 scene_prompts must follow the blueprint scene-for-scene (theme fills in styling details only where the blueprint leaves them open). Return only JSON.`,
  });

  async function callOnce(): Promise<AnalysisResult> {
    // Zyvor only (owner, 2026-10-08): Opus 5.5 writes the scene prompts.
    // Its thinking is always on and counts toward max_tokens, hence 16000;
    // effort is set explicitly because Opus 5.5 defaults to "medium". On a
    // safety refusal the API re-runs the request on its default fallback.
    const response = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      output_config: { effort: "high" },
      betas: ["server-side-fallback-2026-06-01"],
      fallbacks: [{ model: "claude-opus-4-8" }],
      system: ZYVOR_SYSTEM_PROMPT,
      messages: [{ role: "user", content: userContent }],
    });
    if (response.stop_reason === "refusal") throw new Error("Claude declined to analyse this image");
    if (response.stop_reason === "max_tokens") throw new Error("Claude ran out of output tokens before finishing the prompts");
    const block = response.content.find((b) => b.type === "text");
    const raw = (block && "text" in block ? block.text : "").replace(/```json|```/g, "").trim();
    const parsed = JSON.parse(raw) as AnalysisResult;
    return applyConsistencyLock({ ...parsed, video_prompt: parsed.video_prompt ?? "" }, visualRules);
  }

  try {
    return await callOnce();
  } catch (err) {
    console.error("[zyvor]", new Date().toISOString(), "analyze retry:", (err as Error).message);
    return await callOnce();
  }
}

export interface SourceImage {
  base64: string;
  mime: string;
}

export async function analyzeProduct(
  images: SourceImage[],
  brand: Exclude<Brand, "zyvor">,
  categoryHint?: string,
  liveCollections?: string[],
  promptTheme?: PromptTheme | TowishPromptTheme
): Promise<AnalysisResult> {
  let brandCtx = BRAND_CONTEXT[brand];

  // Override Shukham scene environments based on selected theme
  if (brand === "shukham" && promptTheme && SHUKHAM_THEMES[promptTheme as PromptTheme]) {
    const theme = SHUKHAM_THEMES[promptTheme as PromptTheme];
    brandCtx = brandCtx.replace(
      /SCENE ENVIRONMENTS \(use ONLY these for image prompts\):.*$/m,
      `SCENE ENVIRONMENTS (use ONLY these for image prompts): ${theme.scenes}. NEVER use puja rooms, temples or altar settings for this theme unless it naturally fits.`
    ).replace(
      /Tone:.*$/m,
      `Tone: ${theme.tone}.`
    );
  }

  // Override ToWish scene environments based on selected theme
  if (brand === "towish" && promptTheme && TOWISH_THEMES[promptTheme as TowishPromptTheme]) {
    const theme = TOWISH_THEMES[promptTheme as TowishPromptTheme];
    brandCtx = brandCtx.replace(
      /SCENE ENVIRONMENTS \(use ONLY these for image prompts\):.*$/m,
      `SCENE ENVIRONMENTS (use ONLY these for image prompts): ${theme.scenes}. NEVER use temples, spiritual settings, puja rooms, or religious imagery.`
    ).replace(
      /Tone:.*$/m,
      `Tone: ${theme.tone}.`
    );
  }

  // Use live collections from Shopify if available, else fall back to hardcoded list
  const collectionList = (liveCollections && liveCollections.length > 0)
    ? liveCollections
    : BRAND_COLLECTIONS[brand];
  const brandCtxWithCollections = brandCtx.replace(
    /Collections available:.*$/m,
    `Collections available: ${collectionList.join(", ")}.`
  );
  const themeNote = (brand === "shukham" && promptTheme && SHUKHAM_THEMES[promptTheme as PromptTheme])
    ? (() => {
        const t = SHUKHAM_THEMES[promptTheme as PromptTheme];
        return `\n\nSELECTED VISUAL THEME: "${t.label}" — ${t.description}.\nTone: ${t.tone}.\nMANDATORY for ALL 5 scene prompts (1–5):\n1. Use ONLY the theme environments listed above — every scene must feel unmistakably "${t.label}".\n2. The phrase "ultra-hyper-realistic photorealistic commercial product photograph" MUST appear verbatim in every scene prompt.\n3. Lighting, surface textures, props, color palette and mood must all reinforce the "${t.label}" aesthetic.\n4. Do NOT default to generic puja/temple settings unless this theme demands it.`;
      })()
    : (brand === "towish" && promptTheme && TOWISH_THEMES[promptTheme as TowishPromptTheme])
    ? (() => {
        const t = TOWISH_THEMES[promptTheme as TowishPromptTheme];
        return `\n\nSELECTED VISUAL THEME: "${t.label}" — ${t.description}.\nTone: ${t.tone}.\nMANDATORY for ALL 5 scene prompts (1–5):\n1. Use ONLY the theme environments listed above — every scene must feel unmistakably "${t.label}".\n2. The phrase "ultra-hyper-realistic photorealistic commercial product photograph" MUST appear verbatim in every scene prompt.\n3. Lighting, surface textures, props, color palette and mood must all reinforce the "${t.label}" aesthetic.\n4. Do NOT use generic or off-brand settings.`;
      })()
    : "\n\nMANDATORY: The phrase \"ultra-hyper-realistic photorealistic commercial product photograph\" MUST appear verbatim in every scene prompt (1–5).";
  const pairNote = images.length > 1
    ? `\n\nMULTI-PRODUCT PAIR/SET MODE: ${images.length} product photos are attached — together they form ONE listing sold as a pair/set. Rules:\n1. product_name and description_html must describe the pair/set as a single offering.\n2. product_dna must cover EACH product distinctly (label them "Product 1", "Product 2", …).\n3. Every scene prompt (1–5) MUST feature ALL ${images.length} products together in the same frame, styled as a coordinated pair/set — never show only one of them.\n4. All ${images.length} reference photos are supplied to the image model, so the product-lock sentence in every prompt must read: "Keep ALL products identical to the reference images — same designs, colours, patterns, shapes, proportions and materials; change only the surroundings."\n5. Scene 6 infographic must show all products together, centered as a set.`
    : "";
  const visualRules = await getVisualRules(brand);
  const rulesBlock = rulesForClaude(visualRules);
  const userText = `Brand context:\n${brandCtxWithCollections}${themeNote}${pairNote}${
    categoryHint ? "\nProduct category hint: " + categoryHint : ""
  }${rulesBlock ? `\n\n${rulesBlock}\nThese apply to scene prompts 1–5; the Scene 6 infographic keeps its own background rules.` : ""}\n\nAnalyze ${images.length > 1 ? "these product images" : "this product image"} and generate all content. Return only JSON.`;

  async function callOnce(): Promise<AnalysisResult> {
    const response = await client.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 8000,
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: [
            ...images.map((img): Anthropic.ImageBlockParam => ({
              type: "image",
              source: { type: "base64", media_type: normalizeMime(img.mime), data: img.base64 },
            })),
            { type: "text", text: userText },
          ],
        },
      ],
    });
    const block = response.content.find((b) => b.type === "text");
    const raw = (block && "text" in block ? block.text : "").replace(/```json|```/g, "").trim();
    const parsed = JSON.parse(raw) as AnalysisResult;
    // Scene 6 is the infographic: it keeps its own white layout, so no lock.
    const locked = applyConsistencyLock({ scene_prompts: parsed.scene_prompts?.slice(0, 5) }, visualRules);
    return { ...parsed, scene_prompts: [...(locked.scene_prompts ?? []), ...(parsed.scene_prompts?.slice(5) ?? [])] };
  }

  try {
    return await callOnce();
  } catch (err) {
    // Retry once on malformed JSON / transient failure
    console.error("[content-automation]", new Date().toISOString(), "analyze retry:", (err as Error).message);
    return await callOnce();
  }
}
