import { NextRequest, NextResponse } from "next/server";
import { generateImages } from "@/lib/content-automation/openai";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const prompts: string[] = Array.isArray(body.scene_prompts) ? body.scene_prompts : [];
    if (prompts.length === 0) {
      return NextResponse.json({ error: "No scene_prompts provided." }, { status: 400 });
    }
    const results = await generateImages(prompts);
    return NextResponse.json({
      image_urls: results.map((r) => r.url),
      results,
    });
  } catch (err) {
    console.error("[content-automation]", new Date().toISOString(), "generate-images:", (err as Error).message);
    return NextResponse.json({ error: "Image generation failed: " + (err as Error).message }, { status: 500 });
  }
}
