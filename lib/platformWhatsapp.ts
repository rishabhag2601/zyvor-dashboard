// Platform-level WhatsApp (welcome message at signup). Meta Cloud API only
// lets a business open a chat with an approved template, so this sends one:
// PLATFORM_WA_WELCOME_TEMPLATE with body variables {{1}} client name,
// {{2}} POC name, {{3}} booking link. Off unless all of PLATFORM_WA_TOKEN,
// PLATFORM_WA_PHONE_NUMBER_ID and PLATFORM_WA_WELCOME_TEMPLATE are set.
// Separate from the per-brand WhatsApp module (lib/whatsapp/), which is a
// store's own number and stays behind the go-live guard.
export function platformWhatsAppConfigured(): boolean {
  return !!(process.env.PLATFORM_WA_TOKEN && process.env.PLATFORM_WA_PHONE_NUMBER_ID && process.env.PLATFORM_WA_WELCOME_TEMPLATE);
}

// Returns false when not configured; throws when Meta refuses.
export async function sendPlatformWhatsApp(phoneE164: string, vars: string[]): Promise<boolean> {
  if (!platformWhatsAppConfigured()) return false;
  const res = await fetch(`https://graph.facebook.com/v21.0/${process.env.PLATFORM_WA_PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.PLATFORM_WA_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: phoneE164,
      type: "template",
      template: {
        name: process.env.PLATFORM_WA_WELCOME_TEMPLATE,
        language: { code: process.env.PLATFORM_WA_TEMPLATE_LANG ?? "en" },
        components: [{ type: "body", parameters: vars.map((text) => ({ type: "text", text })) }],
      },
    }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(`WhatsApp ${res.status}: ${body.error?.message ?? "send failed"}`);
  }
  return true;
}
