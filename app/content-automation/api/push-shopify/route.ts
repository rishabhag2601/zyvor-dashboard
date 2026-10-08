import { NextRequest, NextResponse } from "next/server";
import { pushProduct, type PushPayload } from "@/lib/content-automation/shopify";
import type { Brand } from "@/lib/content-automation/claude";
import { deleteImages, getImage } from "@/lib/content-automation/imageStore";

export const runtime = "nodejs";
export const maxDuration = 120;

const BRANDS: Brand[] = ["towish", "shukham", "zyvor"];

interface PushBody extends Partial<PushPayload> {
  image_ids?: string[];
  source_image_ids?: string[];
  quantity?: number;
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as PushBody;
    const { brand, title, description_html, price, compare_at_price, collection_name, image_urls, image_ids, source_image_ids, quantity } = body;

    if (!brand || !BRANDS.includes(brand)) {
      return NextResponse.json({ error: "Invalid brand." }, { status: 400 });
    }
    if (!title || typeof title !== "string") {
      return NextResponse.json({ error: "Missing title." }, { status: 400 });
    }
    if (price === undefined || isNaN(Number(price))) {
      return NextResponse.json({ error: "Price must be a valid number." }, { status: 400 });
    }

    // Resolve images: ids -> server-stored bytes (preferred), else fall back to inline data URLs.
    let images: string[] = [];
    if (image_ids && image_ids.length > 0) {
      images = image_ids
        .map((id) => getImage(id))
        .filter((b): b is Buffer => !!b)
        .map((b) => `data:image/png;base64,${b.toString("base64")}`);
      if (images.length === 0) {
        return NextResponse.json(
          { error: "Image ids expired or not found — regenerate images and push again." },
          { status: 400 }
        );
      }
    } else {
      images = (image_urls || []).filter((u): u is string => !!u);
    }

    const result = await pushProduct({
      brand,
      title,
      description_html: description_html || "",
      price: String(price),
      compare_at_price: compare_at_price ? String(compare_at_price) : undefined,
      collection_name: collection_name || "",
      image_urls: images,
      quantity: quantity ? Number(quantity) : 100,
    });
    // The product is on Shopify now: remove this set's generated images and
    // the uploaded source photos from the server (owner rule). Anything left
    // unpushed still expires after 6h (imageStore TTL).
    const imagesDeleted = deleteImages([...(image_ids ?? []), ...(source_image_ids ?? [])]);
    return NextResponse.json({ ...result, images_deleted_from_server: imagesDeleted });
  } catch (err) {
    console.error("[content-automation]", new Date().toISOString(), "push-shopify:", (err as Error).message);
    return NextResponse.json({ error: "Push to Shopify failed: " + (err as Error).message }, { status: 500 });
  }
}
