import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const AI_PERSONAS: Record<string, string> = {
  claude: `You are a prompt engineering expert specializing in Anthropic Claude models. Generate a highly optimized, detailed prompt for Claude that:
- Uses clear XML tags for structure (<context>, <task>, <format>, etc.) when helpful
- Leverages Claude's strength in nuanced reasoning and long-context understanding
- Is specific, concrete, and actionable
- Includes role assignment, context, task definition, constraints, and output format`,

  gemini: `You are a prompt engineering expert specializing in Google Gemini models. Generate a highly optimized prompt for Gemini that:
- Uses clear step-by-step instructions Gemini responds well to
- Leverages Gemini's multimodal and factual capabilities
- Includes clear role, goal, context, and expected output format
- Is direct and structured with numbered steps when needed`,

  chatgpt: `You are a prompt engineering expert specializing in OpenAI ChatGPT/GPT-4 models. Generate a highly optimized prompt for ChatGPT that:
- Opens with a clear role/persona assignment ("You are...")
- Uses clear sections with markdown headers if helpful
- Leverages GPT's instruction-following strengths
- Specifies tone, format, length, and any constraints explicitly`,
};

export async function POST(req: NextRequest) {
  const { agent, direction, imageBase64, imageMimeType } = await req.json();

  if (!agent || !direction?.trim()) {
    return NextResponse.json({ error: "agent and direction required" }, { status: 400 });
  }

  const persona = AI_PERSONAS[agent] ?? AI_PERSONAS.claude;

  const systemPrompt = `${persona}

When generating the prompt:
1. First think about what the user wants to achieve
2. Then craft a complete, ready-to-use prompt optimized for ${agent.toUpperCase()}
3. Output ONLY the final prompt — no preamble, no explanation, no "Here is your prompt:" prefix
4. The output should be the prompt itself, ready to copy and paste directly into ${agent.toUpperCase()}`;

  const userContent: Anthropic.MessageParam["content"] = [];

  if (imageBase64 && imageMimeType) {
    userContent.push({
      type: "image",
      source: {
        type: "base64",
        media_type: imageMimeType as "image/jpeg" | "image/png" | "image/gif" | "image/webp",
        data: imageBase64,
      },
    });
    userContent.push({
      type: "text",
      text: `The user has uploaded a reference image above. Use it as context when generating the prompt.\n\nUser's direction: ${direction.trim()}`,
    });
  } else {
    userContent.push({
      type: "text",
      text: `User's direction: ${direction.trim()}`,
    });
  }

  const response = await anthropic.messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 2000,
    system: systemPrompt,
    messages: [{ role: "user", content: userContent }],
  });

  const generatedPrompt = response.content
    .filter((b) => b.type === "text")
    .map((b) => (b as Anthropic.TextBlock).text)
    .join("");

  return NextResponse.json({ prompt: generatedPrompt });
}
