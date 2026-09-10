import type { SendResult, TemplateComponents, WaConfig } from "./types";

// The pluggable sending backend. Meta Cloud API today; a BSP (AiSensy/Wati)
// can implement this same interface without touching feature code.
export interface WaSender {
  readonly mock: boolean;
  sendTemplate(
    to: string,
    metaName: string,
    language: string,
    components: TemplateComponents
  ): Promise<SendResult>;
}

const GRAPH = "https://graph.facebook.com/v21.0";

// Build the Cloud API `components` array from our flat TemplateComponents.
function buildComponents(c: TemplateComponents): unknown[] {
  const out: unknown[] = [];
  if (c.headerText) {
    out.push({
      type: "header",
      parameters: [{ type: "text", text: c.headerText }],
    });
  }
  if (c.bodyVars.length) {
    out.push({
      type: "body",
      parameters: c.bodyVars.map((text) => ({ type: "text", text })),
    });
  }
  for (const [idx, suffix] of Object.entries(c.buttonUrlSuffixes ?? {})) {
    out.push({
      type: "button",
      sub_type: "url",
      index: Number(idx),
      parameters: [{ type: "text", text: suffix }],
    });
  }
  return out;
}

class MetaCloudSender implements WaSender {
  readonly mock = false;
  constructor(private cfg: WaConfig) {}

  async sendTemplate(
    to: string,
    metaName: string,
    language: string,
    components: TemplateComponents
  ): Promise<SendResult> {
    try {
      const res = await fetch(`${GRAPH}/${this.cfg.phoneId}/messages`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.cfg.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to,
          type: "template",
          template: {
            name: metaName,
            language: { code: language },
            components: buildComponents(components),
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        return { ok: false, error: data?.error?.message || `HTTP ${res.status}` };
      }
      return { ok: true, waMessageId: data?.messages?.[0]?.id };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "network error" };
    }
  }
}

// Records the send as if it succeeded, so the whole automation/log/analytics
// flow is exercisable before a live WABA exists. Fake but stable message ids.
class MockSender implements WaSender {
  readonly mock = true;
  async sendTemplate(
    to: string,
    metaName: string
  ): Promise<SendResult> {
    const id = `mock.${metaName}.${to}.${Buffer.from(metaName + to).toString("base64url").slice(0, 8)}`;
    return { ok: true, waMessageId: id, mock: true };
  }
}

export function getSender(cfg: WaConfig): WaSender {
  return cfg.configured ? new MetaCloudSender(cfg) : new MockSender();
}
