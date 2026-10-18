import { callOpenAIJson, type VisionPart } from "../aiClient";
import { getDb } from "../db";
import { getAdminContext } from "../shopify";
import type { StoreId } from "../stores";
import { parseRaw } from "../supportEmail/parse";
import type { OrderRecord } from "./lookup";

// Image Inspector agent: when a customer sends photos about an order, it
// compares them with the ordered product's own Shopify photos and reports
// what it sees: is it our product, does it look new and unused or worn, is
// there damage and of what kind, is the original packaging there. The Reply
// Writer decides under the policy using this report; the inspector never
// decides itself. Owner's choice (2026-10-18): OpenAI vision on the existing
// key, not the paid Claude API.

const VISION_MODEL = process.env.SUPPORT_VISION_MODEL || "gpt-4o";
const MAX_CUSTOMER_IMAGES = 4;
const MAX_PRODUCT_IMAGES = 3;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MIN_IMAGE_BYTES = 15 * 1024; // smaller is a signature logo or icon
const LOOKBACK_DAYS = 14;
const SUPPORTED = /^image\/(jpe?g|png|webp)$/i;

export interface VisionReport {
  ran: boolean;
  customerImages: number;
  productImages: number;
  skipped: string[]; // attachments not inspected, and why (video, HEIC, too big)
  isProductPhoto?: boolean;
  matchesOrderedProduct?: "yes" | "no" | "unclear";
  wrongItem?: boolean;
  condition?: "new_unused" | "used_or_worn" | "damaged" | "unclear";
  damageKind?: "none" | "manufacturing_defect" | "transit_damage" | "customer_damage" | "unclear";
  damageDescription?: string;
  originalPackaging?: "yes" | "no" | "unclear";
  confidence?: number;
  summary?: string;
  error?: string;
}

async function customerImages(brand: StoreId, email: { id: number; fromAddress: string; date: Date }): Promise<{ urls: string[]; skipped: string[] }> {
  const db = getDb(brand);
  const mails = await db.supportEmail.findMany({
    where: { brand, direction: "in", fromAddress: email.fromAddress, date: { lte: email.date, gte: new Date(email.date.getTime() - LOOKBACK_DAYS * 86_400_000) }, attachmentsJson: { not: "[]" } },
    orderBy: { date: "desc" },
    take: 5,
    select: { id: true },
  });
  const urls: string[] = [];
  const skipped: string[] = [];
  for (const m of mails) {
    const raw = await db.supportEmailRaw.findUnique({ where: { emailId: m.id } });
    if (!raw) continue;
    const { mail } = await parseRaw(Buffer.from(raw.raw));
    for (const a of mail.attachments) {
      const name = a.filename ?? a.contentType;
      if (/^video\//i.test(a.contentType)) { skipped.push(`${name}: video (not inspected)`); continue; }
      if (!/^image\//i.test(a.contentType)) continue;
      if (!SUPPORTED.test(a.contentType)) { skipped.push(`${name}: ${a.contentType} not readable, ask for JPG/PNG`); continue; }
      if (a.size < MIN_IMAGE_BYTES) continue;
      if (a.size > MAX_IMAGE_BYTES) { skipped.push(`${name}: over 8 MB`); continue; }
      if (urls.length >= MAX_CUSTOMER_IMAGES) { skipped.push(`${name}: over the ${MAX_CUSTOMER_IMAGES}-photo limit`); continue; }
      urls.push(`data:${a.contentType.toLowerCase().replace("jpg", "jpeg")};base64,${Buffer.from(a.content).toString("base64")}`);
    }
  }
  return { urls, skipped };
}

async function productImages(brand: StoreId, productIds: string[]): Promise<{ title: string; urls: string[] }[]> {
  const ctx = await getAdminContext(brand);
  if (!ctx || productIds.length === 0) return [];
  const gql = `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { title images(first: ${MAX_PRODUCT_IMAGES}) { nodes { url(transform: { maxWidth: 900, maxHeight: 900 }) } } } } }`;
  const res = await fetch(`https://${ctx.domain}/admin/api/2024-01/graphql.json`, {
    method: "POST",
    headers: { "X-Shopify-Access-Token": ctx.token, "Content-Type": "application/json" },
    body: JSON.stringify({ query: gql, variables: { ids: productIds.map((id) => `gid://shopify/Product/${id}`) } }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Shopify product images HTTP ${res.status}`);
  const data = (await res.json()) as { data?: { nodes?: ({ title: string; images: { nodes: { url: string }[] } } | null)[] }; errors?: unknown };
  if (data.errors) throw new Error(`Shopify product images: ${JSON.stringify(data.errors).slice(0, 200)}`);
  return (data.data?.nodes ?? []).filter((n): n is NonNullable<typeof n> => !!n?.title).map((n) => ({ title: n.title, urls: n.images.nodes.map((i) => i.url) }));
}

const SYSTEM = `You are a product inspector for Zyvor, an Indian men's jewellery brand (stainless steel and sterling silver bracelets, rings, chains, pendants). A customer sent photos about an order. You get the customer's photos and the official product photos of what they ordered. Report only what the photos show. Be sceptical: customers sometimes send photos of a perfectly fine item to get a refund, or photos of a different item.
Return ONLY a JSON object:
{"isProductPhoto":true|false,"matchesOrderedProduct":"yes|no|unclear","wrongItem":true|false,"condition":"new_unused|used_or_worn|damaged|unclear","damageKind":"none|manufacturing_defect|transit_damage|customer_damage|unclear","damageDescription":"<what and where, or empty>","originalPackaging":"yes|no|unclear","confidence":0.0-1.0,"summary":"<two short sentences for the support team>"}
- isProductPhoto: false if the photos are screenshots, documents, people only, or unrelated.
- matchesOrderedProduct: same design and type as the official photos. Phone photos in poor light lose colour (red threads look black, gold looks brown), and official photos are studio shots: never call it a different product on colour alone. "no" only when the design clearly differs (shape, clasp, pattern, stones, chain type); otherwise "yes", or "unclear" when the photos are too dark, blurry or far away. wrongItem true only when matchesOrderedProduct is "no" and the item plausibly came from us (jewellery with Zyvor packaging).
- condition: new_unused = clean, no wear, as delivered; used_or_worn = scratches from use, tarnish, dirt, skin marks, stretched/loosened; damaged = broken, bent, missing parts, coating defects.
- damageKind: manufacturing_defect = plating/finish flaws, misaligned parts, a join that failed (braid or chain come loose from the clasp, a soldered or glued part separated) on an item that otherwise looks new; transit_damage = crushed box or bent item with damaged packaging; customer_damage ONLY with clear signs of use: wear, dirt, tarnish, scratches across the item, a stretched or deformed shape; none = no damage visible. A broken part alone does not show who broke it: if the item otherwise looks new, use manufacturing_defect or unclear, never customer_damage.
- originalPackaging: is the Zyvor box / pouch / packaging visible.
- confidence: how sure you are of the overall reading. Blurry, dark, cropped or too few photos mean low confidence.`;

export async function inspectImages(brand: StoreId, email: { id: number; fromAddress: string; date: Date }, order: OrderRecord | null): Promise<VisionReport> {
  const { urls, skipped } = await customerImages(brand, email);
  if (urls.length === 0) return { ran: false, customerImages: 0, productImages: 0, skipped };
  const ids = [...new Set((order?.items ?? []).map((i) => i.productId).filter((x): x is string => !!x))].slice(0, 2);
  let products: { title: string; urls: string[] }[] = [];
  let productError: string | undefined;
  try {
    products = await productImages(brand, ids);
  } catch (err) {
    productError = err instanceof Error ? err.message : String(err);
  }
  const parts: VisionPart[] = [];
  if (products.length) {
    for (const p of products) {
      parts.push({ type: "text", text: `OFFICIAL PHOTOS of the ordered product "${p.title}":` });
      for (const u of p.urls) parts.push({ type: "image", url: u });
    }
  } else {
    parts.push({ type: "text", text: `No official product photos available${order ? ` (ordered: ${order.items.map((i) => i.title).join("; ")})` : " (order unknown)"}. Judge condition only; set matchesOrderedProduct to "unclear".` });
  }
  parts.push({ type: "text", text: `CUSTOMER'S PHOTOS (${urls.length}):` });
  for (const u of urls) parts.push({ type: "image", url: u });

  const productCount = products.reduce((n, p) => n + p.urls.length, 0);
  try {
    const r = await callOpenAIJson(SYSTEM, parts, { model: VISION_MODEL, maxTokens: 600 });
    const pick = <T extends string>(v: unknown, allowed: readonly T[], dflt: T): T => (allowed.includes(v as T) ? (v as T) : dflt);
    return {
      ran: true,
      customerImages: urls.length,
      productImages: productCount,
      skipped,
      isProductPhoto: r.isProductPhoto === true,
      matchesOrderedProduct: pick(r.matchesOrderedProduct, ["yes", "no", "unclear"] as const, "unclear"),
      wrongItem: r.wrongItem === true,
      condition: pick(r.condition, ["new_unused", "used_or_worn", "damaged", "unclear"] as const, "unclear"),
      damageKind: pick(r.damageKind, ["none", "manufacturing_defect", "transit_damage", "customer_damage", "unclear"] as const, "unclear"),
      damageDescription: typeof r.damageDescription === "string" ? r.damageDescription.slice(0, 400) : "",
      originalPackaging: pick(r.originalPackaging, ["yes", "no", "unclear"] as const, "unclear"),
      confidence: typeof r.confidence === "number" ? Math.max(0, Math.min(1, r.confidence)) : 0,
      summary: (typeof r.summary === "string" ? r.summary.slice(0, 400) : "") + (productError ? ` (Product photos unavailable: ${productError})` : ""),
    };
  } catch (err) {
    return { ran: false, customerImages: urls.length, productImages: productCount, skipped, error: err instanceof Error ? err.message : String(err) };
  }
}
