// Auto-mode toggles for ad-comment moderation — singleton row per brand,
// default OFF (suggest+approve only) until a user explicitly opts in.
import { getDb } from "../db";
import type { StoreId } from "../stores";

export interface AdCommentSettingsDTO {
  autoReplyGood: boolean;
  autoHideSpam: boolean;
}

export async function getAdCommentSettings(brand: StoreId): Promise<AdCommentSettingsDTO> {
  const db = getDb(brand);
  const row = await db.adCommentSettings.upsert({
    where: { brand },
    update: {},
    create: { brand, autoReplyGood: false, autoHideSpam: false },
  });
  return { autoReplyGood: row.autoReplyGood, autoHideSpam: row.autoHideSpam };
}

export async function setAdCommentSettings(
  brand: StoreId,
  values: Partial<AdCommentSettingsDTO>
): Promise<AdCommentSettingsDTO> {
  const db = getDb(brand);
  const row = await db.adCommentSettings.upsert({
    where: { brand },
    update: { ...values },
    create: { brand, autoReplyGood: values.autoReplyGood ?? false, autoHideSpam: values.autoHideSpam ?? false },
  });
  return { autoReplyGood: row.autoReplyGood, autoHideSpam: row.autoHideSpam };
}
