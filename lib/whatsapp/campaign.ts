import { getDb } from "../db";
import type { StoreId } from "../stores";
import { sendTemplate } from "./send";
import { resolveSegment, type Audience, type SegmentDef } from "./segments";
import { TEMPLATE_BY_KEY } from "./templates";
import type { Trigger } from "./types";
import { assertStoreLive } from "../storeStatus";

// Resolve a template's body variables for one contact: customer_name comes from
// the contact, everything else from the campaign's saved vars (falling back to
// the template's example).
function varsForContact(templateKey: string, campaignVars: Record<string, string>, contactName: string | null): string[] {
  const def = TEMPLATE_BY_KEY[templateKey as Trigger];
  if (!def) return [];
  return def.variables.map((v) => {
    if (v.name === "customer_name") return contactName || "there";
    return campaignVars[v.name] ?? v.example;
  });
}

// Send a campaign to its segment. Marketing opt-out is enforced inside
// sendTemplate; the segment already excludes opted-out contacts. Live sends are
// lightly throttled to stay within WhatsApp tier limits; mock is instant.
export async function sendCampaign(brand: StoreId, campaignId: number): Promise<{ sent: number; failed: number }> {
  await assertStoreLive(brand, "whatsapp_send");
  const db = getDb(brand);
  const c = await db.waCampaign.findUnique({ where: { id: campaignId } });
  if (!c || c.brand !== brand) throw new Error("campaign not found");
  if (c.status === "sending" || c.status === "sent") return { sent: c.sentCount, failed: c.failedCount };

  const seg: SegmentDef = JSON.parse(c.segment || "{}");
  const contacts = await resolveSegment(brand, (seg.audience ?? "opted_in") as Audience);

  await db.waCampaign.update({ where: { id: campaignId }, data: { status: "sending", totalCount: contacts.length } });

  let sent = 0;
  let failed = 0;
  for (const contact of contacts) {
    const res = await sendTemplate({
      brand,
      templateKey: c.templateKey,
      to: contact.phone,
      bodyVars: varsForContact(c.templateKey, seg.vars ?? {}, contact.name),
      trigger: "campaign",
      campaignId,
      contactName: contact.name ?? undefined,
    });
    if (res.ok) sent++;
    else failed++;
    if (!res.mock) await sleep(60); // ~16 msg/s ceiling for live tier safety
  }

  await db.waCampaign.update({
    where: { id: campaignId },
    data: { status: "sent", sentCount: sent, failedCount: failed },
  });
  return { sent, failed };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
