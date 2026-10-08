import { NextRequest, NextResponse } from "next/server";
import {
  analyzeProduct, analyzeZyvorProduct,
  type Brand, type PromptTheme, type TowishPromptTheme, type ZyvorCategory, type ZyvorGender, type ZyvorTheme,
} from "@/lib/content-automation/claude";
import { putImage } from "@/lib/content-automation/imageStore";

export const runtime = "nodejs";
export const maxDuration = 120;

const BRANDS: Brand[] = ["towish", "shukham", "zyvor"];

export async function POST(req: NextRequest) {
  try {
    const form = await req.formData();
    const brand = String(form.get("brand") || "") as Brand;
    // Multi-photo upload ("images", up to 4) for pair/set products; legacy
    // single "image" field still accepted from older clients.
    const files = form.getAll("images").filter((f): f is File => f instanceof File);
    const legacy = form.get("image");
    if (!files.length && legacy instanceof File) files.push(legacy);

    if (!BRANDS.includes(brand)) {
      return NextResponse.json({ error: "Invalid brand." }, { status: 400 });
    }
    if (!files.length) {
      return NextResponse.json({ error: "Missing image file." }, { status: 400 });
    }
    if (files.length > 4) {
      return NextResponse.json({ error: "Maximum 4 product photos." }, { status: 400 });
    }
    for (const file of files) {
      if (!file.type.startsWith("image/")) {
        return NextResponse.json({ error: "Uploaded file is not an image." }, { status: 400 });
      }
      if (file.size > 10 * 1024 * 1024) {
        return NextResponse.json({ error: "Image exceeds 10MB limit." }, { status: 400 });
      }
    }

    const sources = await Promise.all(files.map(async (file) => {
      const buffer = Buffer.from(await file.arrayBuffer());
      return { buffer, base64: buffer.toString("base64"), mime: file.type };
    }));
    const sourceImageIds = sources.map((s) => putImage(s.buffer, s.mime));
    const idFields = { source_image_id: sourceImageIds[0], source_image_ids: sourceImageIds };

    if (brand === "zyvor") {
      const category = (form.get("category") as ZyvorCategory) || "bracelet";
      const gender = (form.get("gender") as ZyvorGender) || "male";
      const theme = (form.get("theme") as ZyvorTheme) || "editorial";
      const collectionsRaw = (form.get("collections") as string) || "";
      const liveCollections: string[] = collectionsRaw ? JSON.parse(collectionsRaw) : [];
      const result = await analyzeZyvorProduct(sources[0].base64, sources[0].mime, category, gender, theme, liveCollections);
      return NextResponse.json({ ...result, ...idFields });
    }

    const categoryHint = (form.get("categoryHint") as string) || undefined;
    const collectionsRaw = (form.get("collections") as string) || "";
    const liveCollections: string[] = collectionsRaw ? JSON.parse(collectionsRaw) : [];
    const promptTheme = (form.get("promptTheme") as PromptTheme | TowishPromptTheme) || undefined;

    const result = await analyzeProduct(
      sources.map((s) => ({ base64: s.base64, mime: s.mime })),
      brand as Exclude<Brand, "zyvor">, categoryHint, liveCollections, promptTheme,
    );
    return NextResponse.json({ ...result, ...idFields });
  } catch (err) {
    console.error("[content-automation]", new Date().toISOString(), "analyze:", (err as Error).message);
    return NextResponse.json({ error: "Analysis failed: " + (err as Error).message }, { status: 500 });
  }
}
