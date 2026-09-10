import { getDb } from "../db";
import type { StoreId } from "../stores";
import { DEFAULT_TEMPLATES } from "./templates";

// Ops-alert templates (Inventory module) — not order-lifecycle triggers, so
// no WaAutomation row (nothing to enable/disable per-order). Seeded as DRAFT;
// the user sets the real Meta-approved template name + flips status to
// APPROVED in the existing Templates tab once Meta approves it.
const ALERT_TEMPLATES = [
  {
    key: "inventory_low_stock",
    bodyText: "Low stock alert: {{1}} ({{2}}) has {{3}} units left.",
    variables: [
      { index: 1, name: "product_variant", example: "Tiger Eye Bracelet - M" },
      { index: 2, name: "sku", example: "TEB-M-01" },
      { index: 3, name: "quantity", example: "8" },
    ],
  },
  {
    key: "meta_balance_low",
    bodyText: "Meta Ads balance alert for {{1}}: prepaid balance is ₹{{2}}.",
    variables: [
      { index: 1, name: "brand", example: "Zyvor" },
      { index: 2, name: "balance", example: "1,850.00" },
    ],
  },
];

export async function ensureAlertTemplates(brand: StoreId): Promise<void> {
  const db = getDb(brand);
  const existing = new Set(
    (await db.waTemplate.findMany({ where: { brand, key: { in: ALERT_TEMPLATES.map((t) => t.key) } }, select: { key: true } })).map((t) => t.key)
  );
  for (const t of ALERT_TEMPLATES) {
    if (existing.has(t.key)) continue;
    await db.waTemplate.create({
      data: {
        brand,
        key: t.key,
        metaName: "",
        category: "UTILITY",
        language: "en",
        status: "DRAFT",
        bodyText: t.bodyText,
        footerText: "",
        buttons: "[]",
        variables: JSON.stringify(t.variables),
      },
    });
  }
}

// Ensure a store has a WaTemplate row + WaAutomation row for every default
// trigger. Idempotent — only creates what's missing, never overwrites edits.
// Called lazily whenever the WhatsApp UI/API for a brand is first touched.
export async function ensureWaDefaults(brand: StoreId): Promise<void> {
  const db = getDb(brand);
  const existingTpl = new Set(
    (await db.waTemplate.findMany({ where: { brand }, select: { key: true } })).map((t) => t.key)
  );
  const existingAuto = new Set(
    (await db.waAutomation.findMany({ where: { brand }, select: { trigger: true } })).map((a) => a.trigger)
  );

  for (const def of DEFAULT_TEMPLATES) {
    if (!existingTpl.has(def.key)) {
      await db.waTemplate.create({
        data: {
          brand,
          key: def.key,
          metaName: "",
          category: def.category,
          language: "en",
          status: "DRAFT",
          bodyText: def.bodyText,
          footerText: def.footerText,
          buttons: JSON.stringify(def.buttons),
          variables: JSON.stringify(def.variables),
        },
      });
    }
    if (!existingAuto.has(def.key)) {
      const isCart = def.key === "abandoned_cart";
      await db.waAutomation.create({
        data: {
          brand,
          trigger: def.key,
          templateKey: def.key,
          enabled: false, // opt-in per store; nothing fires until switched on
          delayMinutes: isCart ? 60 : 0,
          // Default escalating 3-touch recovery: 1h / 1d / 3d with rising discount.
          config: isCart
            ? JSON.stringify({
                steps: [
                  { delayMinutes: 60, discountCode: "COMEBACK5" },
                  { delayMinutes: 1440, discountCode: "COMEBACK10" },
                  { delayMinutes: 4320, discountCode: "LASTCHANCE15" },
                ],
              })
            : "{}",
        },
      });
    }
  }
}
