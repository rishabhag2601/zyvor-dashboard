// Auto-mode toggles for ad-comment moderation — singleton row per brand,
// default OFF (suggest+approve only) until a user explicitly opts in.
// autoReplyGood is no longer read: auto-reply is switched on per reply type
// (lib/adComments/learning.ts, Setting "{brand}:social_auto_intents").
import { getDb } from "../db";
import type { StoreId } from "../stores";

export interface AdCommentSettingsDTO {
  autoReplyGood: boolean;
  autoHideSpam: boolean;
  autoDeleteAttacks: boolean;
}

export async function getAdCommentSettings(brand: StoreId): Promise<AdCommentSettingsDTO> {
  const db = getDb(brand);
  const row = await db.adCommentSettings.upsert({
    where: { brand },
    update: {},
    create: { brand, autoReplyGood: false, autoHideSpam: false },
  });
  return { autoReplyGood: row.autoReplyGood, autoHideSpam: row.autoHideSpam, autoDeleteAttacks: row.autoDeleteAttacks };
}

export async function setAdCommentSettings(
  brand: StoreId,
  values: Partial<AdCommentSettingsDTO>
): Promise<AdCommentSettingsDTO> {
  const db = getDb(brand);
  const row = await db.adCommentSettings.upsert({
    where: { brand },
    update: { ...values },
    create: { brand, autoReplyGood: values.autoReplyGood ?? false, autoHideSpam: values.autoHideSpam ?? false, autoDeleteAttacks: values.autoDeleteAttacks ?? false },
  });
  return { autoReplyGood: row.autoReplyGood, autoHideSpam: row.autoHideSpam, autoDeleteAttacks: row.autoDeleteAttacks };
}
