// Last sync result per brand, kept in the shared Setting table (mainDb,
// brand-prefixed key) so the page can show when mail was last fetched and
// whether that run failed.
import { mainDb } from "../db";
import type { StoreId } from "../stores";
import type { SyncResult } from "./sync";

const key = (brand: StoreId) => `${brand}:support_email_last_sync`;

export async function saveLastSync(brand: StoreId, result: SyncResult, trigger: string): Promise<void> {
  const value = JSON.stringify({ at: new Date().toISOString(), trigger, ...result });
  await mainDb.setting.upsert({ where: { key: key(brand) }, update: { value }, create: { key: key(brand), value } });
}

export async function readLastSync(brand: StoreId): Promise<(SyncResult & { at: string; trigger: string }) | null> {
  const row = await mainDb.setting.findUnique({ where: { key: key(brand) } });
  if (!row?.value) return null;
  try {
    return JSON.parse(row.value);
  } catch {
    return null;
  }
}
