import { getDb } from "../db";
import type { StoreId } from "../stores";
import { STORES } from "../stores";
import { getWaConfig } from "./config";
import { getSender } from "./sender";
import { normalizePhone } from "./phone";
import { isMarketing, TEMPLATE_BY_KEY } from "./templates";
import type { SendResult, TemplateComponents, Trigger } from "./types";

export interface SendTemplateArgs {
  brand: StoreId;
  templateKey: string; // internal key (usually a Trigger)
  to: string; // raw or normalized phone
  bodyVars?: string[];
  headerText?: string;
  buttonUrlSuffixes?: Record<number, string>;
  // log context
  trigger?: string;
  orderName?: string;
  campaignId?: number;
  contactName?: string;
}

// Render {{n}} tokens + {{brand}}/{{domain}} for a human-readable log/preview
// body. Live sends use the approved template server-side; this is our record.
// Falls back to the DB's own bodyText for templates outside the static
// DEFAULT_TEMPLATES set (custom templates created via the Templates tab,
// including the Inventory alert templates) — TEMPLATE_BY_KEY only covers the
// order-lifecycle triggers seeded by lib/whatsapp/seed.ts.
export async function renderPreview(brand: StoreId, templateKey: string, bodyVars: string[]): Promise<string> {
  const def = TEMPLATE_BY_KEY[templateKey as Trigger];
  const store = STORES[brand];
  let text = def?.bodyText;
  if (text === undefined) {
    const db = getDb(brand);
    const row = await db.waTemplate.findUnique({ where: { brand_key: { brand, key: templateKey } } });
    text = row?.bodyText ?? "";
  }
  bodyVars.forEach((val, i) => {
    text = (text as string).replaceAll(`{{${i + 1}}}`, val);
  });
  return (text as string).replaceAll("{{brand}}", store.name).replaceAll("{{domain}}", store.domain);
}

// Core send: resolves creds/sender, enforces opt-out for marketing, sends, and
// records a WaMessage row either way. Returns the send result.
export async function sendTemplate(args: SendTemplateArgs): Promise<SendResult> {
  const { brand, templateKey } = args;
  const db = getDb(brand);
  const phone = normalizePhone(args.to);
  const bodyVars = args.bodyVars ?? [];

  if (!phone) {
    return { ok: false, error: "invalid phone number" };
  }

  // Opt-out gate: marketing templates require an opted-in contact. Utility
  // (transactional order) templates always go through.
  if (isMarketing(templateKey)) {
    const contact = await db.waContact.findUnique({
      where: { brand_phone: { brand, phone } },
    });
    if (contact && !contact.optedIn) {
      return { ok: false, error: "contact opted out" };
    }
  }

  const cfg = await getWaConfig(brand);
  const sender = getSender(cfg);

  // Resolve the WA-approved template name + language from the store's row.
  const tpl = await db.waTemplate.findUnique({
    where: { brand_key: { brand, key: templateKey } },
  });
  const metaName = tpl?.metaName || templateKey; // mock tolerates key as name
  const language = tpl?.language || "en";

  // Live sends can only use an APPROVED template; mock ignores approval.
  if (!sender.mock && tpl && tpl.status !== "APPROVED") {
    const body = await renderPreview(brand, templateKey, bodyVars);
    await logMessage(args, phone, body, { ok: false, error: `template not approved (${tpl.status})` });
    return { ok: false, error: `template not approved (${tpl.status})` };
  }

  const components: TemplateComponents = {
    bodyVars,
    headerText: args.headerText,
    buttonUrlSuffixes: args.buttonUrlSuffixes,
  };

  const result = await sender.sendTemplate(phone, metaName, language, components);
  const body = await renderPreview(brand, templateKey, bodyVars);
  await logMessage(args, phone, body, result);
  return result;
}

async function logMessage(
  args: SendTemplateArgs,
  phone: string,
  body: string,
  result: SendResult
): Promise<void> {
  const db = getDb(args.brand);
  await db.waMessage.create({
    data: {
      brand: args.brand,
      contactPhone: phone,
      direction: "out",
      templateKey: args.templateKey,
      trigger: args.trigger ?? "",
      campaignId: args.campaignId ?? null,
      orderName: args.orderName ?? "",
      waMessageId: result.waMessageId ?? "",
      status: result.ok ? "sent" : "failed",
      error: result.error ?? "",
      body,
    },
  });
}
