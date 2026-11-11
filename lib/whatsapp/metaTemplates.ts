// Real Meta WhatsApp Business Account (WABA) template management — submit,
// sync status, resubmit, delete. Replaces the old local-only status tracking.
// Reuses lib/whatsapp/config.ts's getWaConfig (env-or-Setting, brand-scoped)
// for the WABA id + token; same Graph API version as lib/whatsapp/sender.ts.
import { getDb } from "../db";
import { getWaConfig } from "./config";
import type { StoreId } from "../stores";
import { resolveBrandTokens } from "./templates";
import type { WaButton, WaAuthConfig } from "./types";

const GRAPH = "https://graph.facebook.com/v21.0";

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

interface TemplateRowLike {
  key: string;
  category: string;
  language: string;
  headerType: string;
  headerText: string;
  bodyText: string;
  footerText: string;
  buttons: string; // JSON
  variables: string; // JSON
  authConfig: string; // JSON
}

function parseButtons(row: TemplateRowLike): WaButton[] {
  try {
    return JSON.parse(row.buttons || "[]");
  } catch {
    return [];
  }
}
function parseVariables(row: TemplateRowLike): { index: number; name: string; example: string }[] {
  try {
    return JSON.parse(row.variables || "[]");
  } catch {
    return [];
  }
}
function parseAuthConfig(row: TemplateRowLike): WaAuthConfig {
  try {
    const c = JSON.parse(row.authConfig || "{}");
    return {
      addSecurityRecommendation: !!c.addSecurityRecommendation,
      codeExpirationMinutes: Number(c.codeExpirationMinutes) || 0,
      otpType: c.otpType === "ONE_TAP" || c.otpType === "ZERO_TAP" ? c.otpType : "COPY_CODE",
      packageName: c.packageName || undefined,
      signatureHash: c.signatureHash || undefined,
    };
  } catch {
    return { addSecurityRecommendation: false, codeExpirationMinutes: 0, otpType: "COPY_CODE" };
  }
}

const NAME_RE = /^[a-z0-9_]+$/;
const BODY_VAR_RE = /\{\{(\d+)\}\}/g;

// Client- and server-side validation — mirrors Meta's own rejection rules so
// bad submissions never leave the app (guardrail: don't let mismatched
// variable count / missing dynamic-button examples reach Meta).
export function validateTemplate(row: TemplateRowLike): ValidationResult {
  const errors: string[] = [];
  if (!NAME_RE.test(row.key)) {
    errors.push("Template name must be lowercase letters, numbers, and underscores only");
  }

  if (row.category === "AUTHENTICATION") {
    const auth = parseAuthConfig(row);
    if (auth.otpType === "ONE_TAP" && (!auth.packageName || !auth.signatureHash)) {
      errors.push("ONE_TAP requires package_name and signature_hash");
    }
    return { ok: errors.length === 0, errors };
  }

  const bodyVarNumbers = new Set<number>();
  for (const m of row.bodyText.matchAll(BODY_VAR_RE)) bodyVarNumbers.add(Number(m[1]));
  const variables = parseVariables(row);
  const filledExamples = variables.filter((v) => v.example && v.example.trim() !== "");
  if (bodyVarNumbers.size !== filledExamples.length) {
    errors.push(`Body has ${bodyVarNumbers.size} variable(s) but ${filledExamples.length} example value(s) are filled — they must match exactly`);
  }
  for (const n of bodyVarNumbers) {
    if (!variables.some((v) => v.index === n)) errors.push(`Missing variable descriptor for {{${n}}}`);
  }

  const buttons = parseButtons(row);
  for (const b of buttons) {
    if (b.type === "URL" && b.url?.trim().endsWith("{{1}}") && !b.example?.trim()) {
      errors.push(`Button "${b.text}" has a dynamic URL ({{1}}) but no example URL`);
    }
  }

  return { ok: errors.length === 0, errors };
}

// DB row -> Meta's `components` array for POST /{waba}/message_templates.
export function buildMetaComponents(row: TemplateRowLike): Record<string, unknown>[] {
  if (row.category === "AUTHENTICATION") {
    const auth = parseAuthConfig(row);
    const components: Record<string, unknown>[] = [
      { type: "BODY", add_security_recommendation: auth.addSecurityRecommendation },
    ];
    if (auth.codeExpirationMinutes > 0) {
      components.push({ type: "FOOTER", code_expiration_minutes: auth.codeExpirationMinutes });
    }
    const otpButton: Record<string, unknown> = { type: "OTP", otp_type: auth.otpType };
    if (auth.otpType === "ONE_TAP") {
      otpButton.package_name = auth.packageName;
      otpButton.signature_hash = auth.signatureHash;
    }
    components.push({ type: "BUTTONS", buttons: [otpButton] });
    return components;
  }

  const components: Record<string, unknown>[] = [];
  if (row.headerType === "TEXT" && row.headerText.trim()) {
    components.push({ type: "HEADER", format: "TEXT", text: row.headerText });
  }

  const variables = parseVariables(row);
  const bodyComponent: Record<string, unknown> = { type: "BODY", text: row.bodyText };
  if (variables.length > 0) {
    bodyComponent.example = { body_text: [variables.sort((a, b) => a.index - b.index).map((v) => v.example)] };
  }
  components.push(bodyComponent);

  if (row.footerText.trim()) components.push({ type: "FOOTER", text: row.footerText });

  const buttons = parseButtons(row);
  if (buttons.length > 0) {
    components.push({
      type: "BUTTONS",
      buttons: buttons.map((b) => {
        if (b.type === "URL") {
          const out: Record<string, unknown> = { type: "URL", text: b.text, url: b.url };
          if (b.url?.trim().endsWith("{{1}}")) out.example = [b.example];
          return out;
        }
        if (b.type === "PHONE_NUMBER") return { type: "PHONE_NUMBER", text: b.text, phone_number: b.phone };
        return { type: "QUICK_REPLY", text: b.text };
      }),
    });
  }

  return components;
}

async function requireWaba(brand: StoreId): Promise<{ token: string; wabaId: string } | { error: string }> {
  const cfg = await getWaConfig(brand);
  if (!cfg.configured) return { error: `WhatsApp not configured for brand "${brand}" (missing phone ID / token) — set it in the WhatsApp → Settings tab` };
  if (!cfg.wabaId) return { error: `WhatsApp Business Account ID not set for brand "${brand}" — set it in the WhatsApp → Settings tab` };
  return { token: cfg.token, wabaId: cfg.wabaId };
}

export interface SubmitResult {
  ok: boolean;
  error?: string;
  metaTemplateId?: string;
}

// What Meta receives: our {{brand}} / {{domain}} / {{track_url}} placeholders
// replaced by the store's real values (Meta rejects them as-is).
function resolveRowForMeta<T extends TemplateRowLike>(row: T, brand: StoreId): T {
  const r = (t: string) => resolveBrandTokens(t, brand);
  return {
    ...row,
    headerText: r(row.headerText),
    bodyText: r(row.bodyText),
    footerText: r(row.footerText),
    buttons: JSON.stringify(parseButtons(row).map((b) => ({
      ...b,
      ...(b.url ? { url: r(b.url) } : {}),
      ...(b.example ? { example: r(b.example) } : {}),
    }))),
  };
}

export async function submitTemplate(brand: StoreId, key: string): Promise<SubmitResult> {
  const db = getDb(brand);
  const stored = await db.waTemplate.findUnique({ where: { brand_key: { brand, key } } });
  if (!stored) return { ok: false, error: "template not found" };
  const row = resolveRowForMeta(stored, brand);

  const validation = validateTemplate(row);
  if (!validation.ok) return { ok: false, error: validation.errors.join("; ") };

  const waba = await requireWaba(brand);
  if ("error" in waba) return { ok: false, error: waba.error };

  const components = buildMetaComponents(row);
  try {
    const res = await fetch(`${GRAPH}/${waba.wabaId}/message_templates`, {
      method: "POST",
      headers: { Authorization: `Bearer ${waba.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: row.key, category: row.category, language: row.language, components }),
    });
    const data = await res.json();
    if (!res.ok || data?.error) {
      return { ok: false, error: data?.error?.error_user_msg || data?.error?.message || `HTTP ${res.status}` };
    }
    await db.waTemplate.update({
      where: { brand_key: { brand, key } },
      data: {
        metaName: row.metaName || row.key,
        metaTemplateId: String(data.id ?? ""),
        status: "PENDING",
        rejectedReason: "",
      },
    });
    return { ok: true, metaTemplateId: String(data.id ?? "") };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "network error" };
  }
}

// Best-effort delete-by-name (Meta blocks re-submitting the same name while a
// rejected version still exists), then a fresh submit. A missing/404 delete
// is not an error — nothing to clean up.
export async function resubmitTemplate(brand: StoreId, key: string): Promise<SubmitResult> {
  const db = getDb(brand);
  const row = await db.waTemplate.findUnique({ where: { brand_key: { brand, key } } });
  if (!row) return { ok: false, error: "template not found" };

  if (row.metaTemplateId || row.metaName) {
    const waba = await requireWaba(brand);
    if (!("error" in waba)) {
      try {
        await fetch(`${GRAPH}/${waba.wabaId}/message_templates?name=${encodeURIComponent(row.metaName || row.key)}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${waba.token}` },
        });
      } catch {
        // best-effort — proceed to submit regardless
      }
    }
  }
  return submitTemplate(brand, key);
}

export interface DeleteResult {
  ok: boolean;
  metaError?: string; // Meta-side delete failure, surfaced distinctly — local row is removed regardless
}

export async function deleteTemplate(brand: StoreId, key: string): Promise<DeleteResult> {
  const db = getDb(brand);
  const row = await db.waTemplate.findUnique({ where: { brand_key: { brand, key } } });
  if (!row) return { ok: true };

  let metaError: string | undefined;
  if (row.metaTemplateId || row.status !== "DRAFT") {
    const waba = await requireWaba(brand);
    if ("error" in waba) {
      metaError = waba.error;
    } else {
      try {
        const res = await fetch(`${GRAPH}/${waba.wabaId}/message_templates?name=${encodeURIComponent(row.metaName || row.key)}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${waba.token}` },
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          // 404-ish "not found" is fine — nothing to delete on Meta's side.
          const msg = data?.error?.message || "";
          if (!/not.*found|does not exist/i.test(msg)) metaError = msg || `HTTP ${res.status}`;
        }
      } catch (err) {
        metaError = err instanceof Error ? err.message : "network error";
      }
    }
  }

  await db.waTemplate.delete({ where: { brand_key: { brand, key } } });
  return { ok: true, metaError };
}

export interface SyncResult {
  ok: boolean;
  error?: string;
  synced?: number;
  updated?: number;
}

// GET the WABA's full template list and reconcile local status/category/
// language/rejected_reason for every row that's actually been submitted
// (metaName set). Rows never submitted are left alone.
export async function syncTemplateStatuses(brand: StoreId): Promise<SyncResult> {
  const waba = await requireWaba(brand);
  if ("error" in waba) return { ok: false, error: waba.error };

  const db = getDb(brand);
  const rows = await db.waTemplate.findMany({ where: { brand, metaName: { not: "" } } });
  if (rows.length === 0) return { ok: true, synced: 0, updated: 0 };
  const byName = new Map(rows.map((r) => [r.metaName, r]));

  const metaByName = new Map<string, { status: string; category: string; language: string; rejected_reason?: string; id: string }>();
  let url = `${GRAPH}/${waba.wabaId}/message_templates?${new URLSearchParams({
    fields: "name,status,category,language,rejected_reason,id",
    limit: "200",
    access_token: waba.token,
  })}`;
  let pages = 0;
  try {
    while (url && pages < 20) {
      const res = await fetch(url);
      const data = await res.json();
      if (data?.error) return { ok: false, error: data.error.message };
      for (const t of data.data ?? []) metaByName.set(t.name, t);
      url = data.paging?.next ?? "";
      pages++;
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "network error" };
  }

  let updated = 0;
  for (const [name, local] of byName) {
    const remote = metaByName.get(name);
    if (!remote) continue;
    await db.waTemplate.update({
      where: { id: local.id },
      data: {
        status: remote.status,
        category: remote.category,
        language: remote.language,
        rejectedReason: remote.rejected_reason ?? "",
        metaTemplateId: remote.id,
      },
    });
    updated++;
  }
  return { ok: true, synced: metaByName.size, updated };
}
