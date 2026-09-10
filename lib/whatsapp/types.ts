import type { StoreId } from "../stores";

// The lifecycle triggers the engine can fire. Kept in sync with the default
// templates (lib/whatsapp/templates.ts) and automation rows (WaAutomation).
export const TRIGGERS = [
  "order_confirmed",
  "cod_confirmation",
  "order_paid",
  "order_cancelled",
  "order_shipped",
  "out_for_delivery",
  "order_delivered",
  "order_rto",
  "abandoned_cart",
] as const;

export type Trigger = (typeof TRIGGERS)[number];

export interface WaConfig {
  brand: StoreId;
  phoneId: string; // WhatsApp phone number ID
  token: string; // permanent access token
  wabaId: string; // WhatsApp Business Account ID
  appSecret: string; // for webhook HMAC verification
  configured: boolean; // true only when phoneId + token present
}

// A template button (URL buttons carry an example/dynamic suffix).
export interface WaButton {
  type: "URL" | "QUICK_REPLY" | "PHONE_NUMBER";
  text: string;
  url?: string;
  phone?: string;
  // Required by Meta at submission time when `url` ends in "{{1}}" — a full
  // sample URL, e.g. "https://zyvor.in/track/AWB123456789".
  example?: string;
}

// Authentication-category templates use Meta's fixed OTP structure — no free
// body/header/footer text, just these toggles. See lib/whatsapp/metaTemplates.ts.
export interface WaAuthConfig {
  addSecurityRecommendation: boolean;
  codeExpirationMinutes: number; // 0 = omit the FOOTER component
  otpType: "COPY_CODE" | "ONE_TAP" | "ZERO_TAP";
  packageName?: string; // required for ONE_TAP
  signatureHash?: string; // required for ONE_TAP
}

// A template variable descriptor — documents what {{n}} means and how to
// resolve it from an event payload (see resolveVars in send.ts).
export interface WaVar {
  index: number; // 1-based, matches {{n}}
  name: string; // e.g. "customer_name"
  example: string;
}

// The result of a send attempt.
export interface SendResult {
  ok: boolean;
  waMessageId?: string;
  error?: string;
  mock?: boolean; // true when sent via MockSender (no live creds)
}

// Components passed to a template send: the ordered body variable values, plus
// optional header var and button URL suffixes.
export interface TemplateComponents {
  bodyVars: string[];
  headerText?: string;
  buttonUrlSuffixes?: Record<number, string>; // buttonIndex -> dynamic url tail
}
