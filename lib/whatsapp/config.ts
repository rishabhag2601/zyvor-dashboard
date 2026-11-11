// Setting is never brand-routed (mixed global/prefixed keys) — always mainDb.
import { randomBytes } from "node:crypto";
import { mainDb as db } from "../db";
import { getBrandSettings } from "../settingsServer";
import type { StoreId } from "../stores";
import type { WaConfig } from "./types";

// The Setting keys (per-brand, stored as "{brand}:{key}") this feature owns.
export const WA_SETTING_KEYS = [
  "wa_phone_id",
  "wa_token",
  "wa_waba_id",
  "wa_app_secret",
  "wa_display_number", // human-readable number, for display only
  "wa_verify_token", // webhook subscription verify token
] as const;

const SECRET_KEYS = new Set(["wa_token", "wa_app_secret"]);

// Bearer token Fastrr sends with its abandoned-cart webhook
// ({BRAND}_FASTRR_WEBHOOK_SECRET env, else Setting "{brand}:fastrr_webhook_secret",
// created on first use so the Settings tab can show it for pasting into Fastrr).
export async function getFastrrWebhookSecret(brand: StoreId, create = false): Promise<string> {
  const env = process.env[`${brand.toUpperCase()}_FASTRR_WEBHOOK_SECRET`];
  if (env) return env;
  const key = `${brand}:fastrr_webhook_secret`;
  const row = await db.setting.findUnique({ where: { key } });
  if (row?.value || !create) return row?.value ?? "";
  const value = randomBytes(24).toString("hex");
  await db.setting.create({ data: { key, value } });
  return value;
}

// Persist provided WA settings for a brand. Empty/undefined values are skipped
// so a blank field in the UI never wipes an existing secret.
export async function saveWaSettings(brand: StoreId, values: Record<string, string>): Promise<void> {
  await Promise.all(
    WA_SETTING_KEYS.filter((k) => typeof values[k] === "string" && values[k] !== "").map((k) =>
      db.setting.upsert({
        where: { key: `${brand}:${k}` },
        update: { value: values[k] },
        create: { key: `${brand}:${k}`, value: values[k] },
      })
    )
  );
}

// Settings for the UI: secrets are masked to a "set / not set" marker so we
// never ship raw tokens to the browser.
export async function getWaSettingsForUi(brand: StoreId): Promise<Record<string, string | boolean>> {
  const s = await getBrandSettings(brand);
  const out: Record<string, string | boolean> = {};
  for (const k of WA_SETTING_KEYS) {
    out[k] = SECRET_KEYS.has(k) ? !!s[k] : s[k] ?? "";
  }
  return out;
}

// Per-store WhatsApp credentials live as "{brand}:wa_*" Setting rows (managed
// from the WhatsApp settings tab). Env vars ({BRAND}_WA_*) win when present so
// production can inject secrets without the DB. No creds → configured:false,
// which flips the engine into MockSender mode.
export async function getWaConfig(brand: StoreId): Promise<WaConfig> {
  const s = await getBrandSettings(brand);
  const p = brand.toUpperCase();
  const env = (k: string) => process.env[`${p}_WA_${k}`] || "";

  const phoneId = env("PHONE_ID") || s.wa_phone_id || "";
  const token = env("TOKEN") || s.wa_token || "";
  const wabaId = env("WABA_ID") || s.wa_waba_id || "";
  const appSecret = env("APP_SECRET") || s.wa_app_secret || "";

  return {
    brand,
    phoneId,
    token,
    wabaId,
    appSecret,
    configured: !!(phoneId && token),
  };
}
