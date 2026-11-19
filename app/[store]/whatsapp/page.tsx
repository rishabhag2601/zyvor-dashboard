"use client";
import { useState, useEffect, useCallback } from "react";
import StatTile from "@/app/components/StatTile";

// ── shared styles ─────────────────────────────────────────────────────────
const card = { background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px" } as const;
const input = { background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "6px", padding: "7px 10px", color: "#101a33", fontSize: "13px", outline: "none" } as const;
const btn = (on = true) => ({ padding: "7px 16px", borderRadius: "7px", border: "none", background: on ? "#25D366" : "#d6dbe6", color: on ? "#062b16" : "#4a5670", fontSize: "12px", fontWeight: 700, cursor: on ? "pointer" : "not-allowed" } as const);

const TABS = ["Overview", "Automations", "Campaigns", "Templates", "Contacts", "Logs", "Voice Agent", "Settings"] as const;
type Tab = (typeof TABS)[number];

const STATUS_COLOR: Record<string, string> = {
  queued: "#4a5670", sent: "#2563eb", delivered: "#0f9960", read: "#25D366", failed: "#dc2f4a",
};

export default function WhatsAppPage() {
  const [tab, setTab] = useState<Tab>("Overview");
  const [mode, setMode] = useState<"live" | "mock">("mock");

  return (
    <div style={{ padding: "28px 32px", maxWidth: "1100px", margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "18px", flexWrap: "wrap", gap: "12px" }}>
        <div>
          <h1 style={{ fontSize: "24px", fontWeight: 800, color: "#101a33", margin: 0 }}>WhatsApp</h1>
          <p style={{ fontSize: "12px", color: "#8a94aa", marginTop: "3px" }}>Order notifications, recovery &amp; broadcasts</p>
        </div>
        <span style={{
          fontSize: "11px", fontWeight: 700, padding: "5px 12px", borderRadius: "20px",
          background: mode === "live" ? "rgba(37,211,102,0.15)" : "rgba(245,158,11,0.15)",
          color: mode === "live" ? "#25D366" : "#b45309",
          border: `1px solid ${mode === "live" ? "rgba(37,211,102,0.3)" : "rgba(245,158,11,0.3)"}`,
        }}>{mode === "live" ? "● LIVE" : "● TEST MODE (no credentials)"}</span>
      </div>

      {/* tab bar */}
      <div style={{ display: "flex", gap: "4px", marginBottom: "18px", borderBottom: "1px solid #e6e9f1" }}>
        {TABS.map((t) => (
          <button key={t} onClick={() => setTab(t)} style={{
            background: "none", border: "none", cursor: "pointer",
            padding: "9px 14px", fontSize: "13px", fontWeight: 600,
            color: tab === t ? "#25D366" : "#4a5670",
            borderBottom: tab === t ? "2px solid #25D366" : "2px solid transparent",
            marginBottom: "-1px",
          }}>{t}</button>
        ))}
      </div>

      {tab === "Overview" && <Overview onMode={setMode} />}
      {tab === "Automations" && <Automations />}
      {tab === "Campaigns" && <Campaigns />}
      {tab === "Templates" && <Templates />}
      {tab === "Contacts" && <Contacts />}
      {tab === "Logs" && <Logs />}
      {tab === "Voice Agent" && <VoiceAgentShares />}
      {tab === "Settings" && <Settings onMode={setMode} />}
    </div>
  );
}

// ── Overview ────────────────────────────────────────────────────────────────
interface OverviewData {
  mode: "live" | "mock"; counts: Record<string, number>; totalSent: number;
  deliveryRate: number; readRate: number; activeAutomations: number; contacts: number; optedOut: number;
}
function Overview({ onMode }: { onMode: (m: "live" | "mock") => void }) {
  const [d, setD] = useState<OverviewData | null>(null);
  useEffect(() => {
    fetch("/api/whatsapp/overview").then((r) => r.json()).then((data: OverviewData) => { setD(data); onMode(data.mode); });
  }, [onMode]);
  if (!d) return <Loading />;
  const stat = (label: string, value: string | number, color: string, sub?: string) => (
    <StatTile label={label} value={value} accent={color} sub={sub} />
  );
  return (
    <>
      <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "10px", marginBottom: "14px" }}>
        {stat("Messages sent", d.totalSent, "#25D366")}
        {stat("Delivery rate", `${d.deliveryRate}%`, "#0f9960")}
        {stat("Read rate", `${d.readRate}%`, "#2563eb")}
        {stat("Failed", d.counts.failed ?? 0, "#dc2f4a")}
      </div>
      <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "10px" }}>
        {stat("Active automations", d.activeAutomations, "#4a54e1")}
        {stat("Contacts", d.contacts, "#7c3aed")}
        {stat("Opted out", d.optedOut, "#b45309")}
      </div>
      {d.mode === "mock" && (
        <div style={{ ...card, padding: "14px 18px", marginTop: "14px", borderLeft: "3px solid #b45309" }}>
          <div style={{ fontSize: "13px", color: "#101a33", fontWeight: 600, marginBottom: "4px" }}>Test mode</div>
          <div style={{ fontSize: "12px", color: "#4a5670", lineHeight: 1.5 }}>
            No WhatsApp Business API credentials yet — sends are simulated and logged so you can build &amp; test the full flow.
            Add credentials in the <b style={{ color: "#25D366" }}>Settings</b> tab to go live.
          </div>
        </div>
      )}
    </>
  );
}

// ── Automations ───────────────────────────────────────────────────────────
interface CartStep { delayMinutes: number; discountCode?: string }
interface Automation { trigger: string; title: string; category: string; enabled: boolean; delayMinutes: number; config: { steps?: CartStep[] }; }
function Automations() {
  const [rows, setRows] = useState<Automation[]>([]);
  const load = useCallback(() => { fetch("/api/whatsapp/automations").then((r) => r.json()).then((d) => setRows(d.automations)); }, []);
  useEffect(load, [load]);
  const put = (trigger: string, patch: Record<string, unknown>) =>
    fetch("/api/whatsapp/automations", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trigger, ...patch }) });
  const toggle = async (trigger: string, enabled: boolean) => {
    setRows((p) => p.map((r) => (r.trigger === trigger ? { ...r, enabled } : r)));
    await put(trigger, { enabled });
  };
  const setDelay = async (trigger: string, delayMinutes: number) => {
    setRows((p) => p.map((r) => (r.trigger === trigger ? { ...r, delayMinutes } : r)));
    await put(trigger, { delayMinutes });
  };
  const setSteps = async (trigger: string, steps: CartStep[]) => {
    setRows((p) => p.map((r) => (r.trigger === trigger ? { ...r, config: { ...r.config, steps } } : r)));
    await put(trigger, { config: { steps } });
  };
  if (!rows.length) return <Loading />;
  return (
    <div style={{ ...card, overflow: "hidden" }}>
      {rows.map((r, i) => (
        <div key={r.trigger} style={{ padding: "14px 18px", borderTop: i ? "1px solid #e6e9f1" : "none" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <Switch on={r.enabled} onChange={(v) => toggle(r.trigger, v)} />
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: "13px", fontWeight: 600, color: "#101a33" }}>{r.title}</div>
              <div style={{ fontSize: "11px", color: "#8a94aa", marginTop: "2px" }}>
                {r.category === "MARKETING" ? "Marketing · opt-in required" : "Transactional"}
              </div>
            </div>
            {r.trigger !== "abandoned_cart" && (
              <label style={{ fontSize: "11px", color: "#4a5670", display: "flex", alignItems: "center", gap: "6px" }}>
                delay
                <input type="number" min={0} value={r.delayMinutes} onChange={(e) => setDelay(r.trigger, parseInt(e.target.value) || 0)}
                  style={{ ...input, width: "62px", padding: "4px 6px" }} />
                min
              </label>
            )}
          </div>
          {r.trigger === "abandoned_cart" && r.enabled && (
            <CartSteps steps={r.config.steps ?? [{ delayMinutes: 60 }]} onChange={(s) => setSteps(r.trigger, s)} />
          )}
        </div>
      ))}
    </div>
  );
}

function CartSteps({ steps, onChange }: { steps: CartStep[]; onChange: (s: CartStep[]) => void }) {
  const fmt = (m: number) => (m >= 1440 ? `${Math.round(m / 1440)}d` : m >= 60 ? `${Math.round(m / 60)}h` : `${m}m`);
  const set = (i: number, patch: Partial<CartStep>) => onChange(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <div style={{ marginTop: "12px", marginLeft: "50px", padding: "12px 14px", background: "#f7f8fc", borderRadius: "8px", border: "1px solid #e6e9f1" }}>
      <div style={{ fontSize: "11px", color: "#4a5670", marginBottom: "8px", fontWeight: 600 }}>Recovery sequence ({steps.length} touch{steps.length > 1 ? "es" : ""})</div>
      {steps.map((s, i) => (
        <div key={i} style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "6px" }}>
          <span style={{ fontSize: "11px", color: "#8a94aa", width: "42px" }}>#{i + 1} · {fmt(s.delayMinutes)}</span>
          <label style={{ fontSize: "11px", color: "#4a5670", display: "flex", alignItems: "center", gap: "4px" }}>
            after
            <input type="number" min={0} value={s.delayMinutes} onChange={(e) => set(i, { delayMinutes: parseInt(e.target.value) || 0 })}
              style={{ ...input, width: "70px", padding: "3px 6px" }} /> min
          </label>
          <input placeholder="discount code" value={s.discountCode ?? ""} onChange={(e) => set(i, { discountCode: e.target.value })}
            style={{ ...input, width: "130px", padding: "3px 8px" }} />
          <button onClick={() => onChange(steps.filter((_, j) => j !== i))} style={{ background: "none", border: "none", color: "#8a94aa", cursor: "pointer", fontSize: "15px" }}>×</button>
        </div>
      ))}
      <button onClick={() => onChange([...steps, { delayMinutes: 1440, discountCode: "" }])}
        style={{ marginTop: "4px", background: "none", border: "1px dashed #d6dbe6", borderRadius: "6px", color: "#4a5670", cursor: "pointer", fontSize: "11px", padding: "4px 10px" }}>+ add touch</button>
    </div>
  );
}

// ── Templates ─────────────────────────────────────────────────────────────
interface WaButtonForm { type: "URL" | "QUICK_REPLY" | "PHONE_NUMBER"; text: string; url?: string; phone?: string; example?: string; }
interface TplVariable { index: number; name: string; example: string; }
interface AuthConfig { addSecurityRecommendation: boolean; codeExpirationMinutes: number; otpType: "COPY_CODE" | "ONE_TAP" | "ZERO_TAP"; packageName?: string; signatureHash?: string; }
interface Template {
  key: string; metaName: string; category: string; language: string; status: string;
  headerType: string; headerText: string; bodyText: string; footerText: string;
  buttons: WaButtonForm[]; variables: TplVariable[]; authConfig: AuthConfig;
  metaTemplateId: string; rejectedReason: string; editable: boolean; preview: string;
}
type Draft = Omit<Template, "metaName" | "status" | "metaTemplateId" | "rejectedReason" | "editable" | "preview">;

const EMPTY_AUTH: AuthConfig = { addSecurityRecommendation: true, codeExpirationMinutes: 10, otpType: "COPY_CODE" };
const EMPTY_DRAFT: Draft = { key: "", category: "UTILITY", language: "en", headerType: "NONE", headerText: "", bodyText: "", footerText: "", buttons: [], variables: [], authConfig: EMPTY_AUTH };

const NAME_RE = /^[a-z0-9_]+$/;
const VAR_RE = /\{\{(\d+)\}\}/g;

function deriveVariables(bodyText: string, existing: TplVariable[]): TplVariable[] {
  const nums = new Set<number>();
  for (const m of bodyText.matchAll(VAR_RE)) nums.add(Number(m[1]));
  const sorted = [...nums].sort((a, b) => a - b);
  return sorted.map((n) => existing.find((v) => v.index === n) ?? { index: n, name: "", example: "" });
}

function validateDraft(d: Draft): string[] {
  const errors: string[] = [];
  if (!NAME_RE.test(d.key)) errors.push("Name must be lowercase letters, numbers, and underscores only");
  if (d.category === "AUTHENTICATION") {
    if (d.authConfig.otpType === "ONE_TAP" && (!d.authConfig.packageName || !d.authConfig.signatureHash)) {
      errors.push("ONE_TAP requires package name and signature hash");
    }
    return errors;
  }
  if (!d.bodyText.trim()) errors.push("Body text is required");
  const nums = new Set<number>();
  for (const m of d.bodyText.matchAll(VAR_RE)) nums.add(Number(m[1]));
  const filled = d.variables.filter((v) => v.example.trim() !== "");
  if (nums.size !== filled.length) errors.push(`Body has ${nums.size} variable(s) but ${filled.length} example value(s) filled — must match exactly`);
  for (const b of d.buttons) {
    if (b.type === "URL" && b.url?.trim().endsWith("{{1}}") && !b.example?.trim()) {
      errors.push(`Button "${b.text || "(untitled)"}" has a dynamic URL but no example URL`);
    }
    if (b.type === "URL" && !b.url?.trim()) errors.push(`Button "${b.text || "(untitled)"}" needs a URL`);
    if (b.type === "PHONE_NUMBER" && !b.phone?.trim()) errors.push(`Button "${b.text || "(untitled)"}" needs a phone number`);
  }
  return errors;
}

const STATUS_STYLE: Record<string, { bg: string; color: string }> = {
  DRAFT: { bg: "rgba(136,136,170,0.12)", color: "#4a5670" },
  PENDING: { bg: "rgba(245,158,11,0.15)", color: "#b45309" },
  APPROVED: { bg: "rgba(37,211,102,0.15)", color: "#25D366" },
  REJECTED: { bg: "rgba(220,38,38,0.12)", color: "#dc2f4a" },
  PAUSED: { bg: "rgba(245,158,11,0.15)", color: "#b45309" },
  DISABLED: { bg: "rgba(220,38,38,0.12)", color: "#dc2f4a" },
};

function TemplateForm({ initial, locked, onSave, onCancel }: { initial: Draft; locked: boolean; onSave: (d: Draft) => Promise<string | null>; onCancel: () => void }) {
  const [d, setD] = useState<Draft>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setBody = (bodyText: string) => setD((p) => ({ ...p, bodyText, variables: deriveVariables(bodyText, p.variables) }));
  const setVar = (index: number, patch: Partial<TplVariable>) => setD((p) => ({ ...p, variables: p.variables.map((v) => (v.index === index ? { ...v, ...patch } : v)) }));
  const addButton = () => setD((p) => ({ ...p, buttons: [...p.buttons, { type: "QUICK_REPLY", text: "" }] }));
  const setButton = (i: number, patch: Partial<WaButtonForm>) => setD((p) => ({ ...p, buttons: p.buttons.map((b, j) => (j === i ? { ...b, ...patch } : b)) }));
  const removeButton = (i: number) => setD((p) => ({ ...p, buttons: p.buttons.filter((_, j) => j !== i) }));

  const errors = validateDraft(d);

  const save = async () => {
    if (errors.length) { setError(errors.join("; ")); return; }
    setSaving(true);
    setError(null);
    const err = await onSave(d);
    setSaving(false);
    if (err) setError(err);
  };

  return (
    <div style={{ ...card, padding: "18px 20px", marginBottom: "14px", border: "1px solid #25D366" }}>
      <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "1fr 160px 140px", gap: "10px", marginBottom: "12px" }}>
        <div>
          <label style={{ fontSize: "11px", color: "#4a5670", display: "block", marginBottom: "4px" }}>Name (lowercase_underscore)</label>
          <input value={d.key} disabled={locked} onChange={(e) => setD((p) => ({ ...p, key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") }))}
            style={{ ...input, width: "100%", opacity: locked ? 0.6 : 1 }} placeholder="order_ready_for_pickup" />
        </div>
        <div>
          <label style={{ fontSize: "11px", color: "#4a5670", display: "block", marginBottom: "4px" }}>Category</label>
          <select value={d.category} onChange={(e) => setD((p) => ({ ...p, category: e.target.value }))} style={{ ...input, width: "100%" }}>
            <option value="UTILITY">UTILITY</option>
            <option value="MARKETING">MARKETING</option>
            <option value="AUTHENTICATION">AUTHENTICATION</option>
          </select>
        </div>
        <div>
          <label style={{ fontSize: "11px", color: "#4a5670", display: "block", marginBottom: "4px" }}>Language</label>
          <select value={d.language} onChange={(e) => setD((p) => ({ ...p, language: e.target.value }))} style={{ ...input, width: "100%" }}>
            <option value="en">en</option>
            <option value="en_US">en_US</option>
            <option value="en_GB">en_GB</option>
            <option value="hi">hi</option>
          </select>
        </div>
      </div>

      {d.category === "AUTHENTICATION" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "10px", marginBottom: "12px" }}>
          <div style={{ fontSize: "11px", color: "#8a94aa" }}>Meta generates the OTP wording itself — no free-text body for AUTHENTICATION templates.</div>
          <label style={{ fontSize: "12px", color: "#101a33", display: "flex", alignItems: "center", gap: "8px" }}>
            <input type="checkbox" checked={d.authConfig.addSecurityRecommendation} onChange={(e) => setD((p) => ({ ...p, authConfig: { ...p.authConfig, addSecurityRecommendation: e.target.checked } }))} />
            Add security recommendation ("don't share this code")
          </label>
          <label style={{ fontSize: "11px", color: "#4a5670", display: "flex", alignItems: "center", gap: "8px" }}>
            Code expires after
            <input type="number" min={0} value={d.authConfig.codeExpirationMinutes} onChange={(e) => setD((p) => ({ ...p, authConfig: { ...p.authConfig, codeExpirationMinutes: parseInt(e.target.value) || 0 } }))} style={{ ...input, width: "70px" }} />
            minutes (0 = no expiry footer)
          </label>
          <div>
            <label style={{ fontSize: "11px", color: "#4a5670", display: "block", marginBottom: "4px" }}>OTP button type</label>
            <select value={d.authConfig.otpType} onChange={(e) => setD((p) => ({ ...p, authConfig: { ...p.authConfig, otpType: e.target.value as AuthConfig["otpType"] } }))} style={{ ...input, width: "200px" }}>
              <option value="COPY_CODE">COPY_CODE</option>
              <option value="ONE_TAP">ONE_TAP (Android autofill)</option>
              <option value="ZERO_TAP">ZERO_TAP</option>
            </select>
          </div>
          {d.authConfig.otpType === "ONE_TAP" && (
            <div style={{ display: "flex", gap: "10px" }}>
              <input placeholder="Android package name" value={d.authConfig.packageName ?? ""} onChange={(e) => setD((p) => ({ ...p, authConfig: { ...p.authConfig, packageName: e.target.value } }))} style={{ ...input, flex: 1 }} />
              <input placeholder="App signature hash" value={d.authConfig.signatureHash ?? ""} onChange={(e) => setD((p) => ({ ...p, authConfig: { ...p.authConfig, signatureHash: e.target.value } }))} style={{ ...input, flex: 1 }} />
            </div>
          )}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "10px", marginBottom: "12px" }}>
          <input placeholder="Header text (optional)" value={d.headerText} onChange={(e) => setD((p) => ({ ...p, headerType: e.target.value ? "TEXT" : "NONE", headerText: e.target.value }))} style={{ ...input, width: "100%" }} />
          <textarea placeholder="Body text — use {{1}}, {{2}} for variables" value={d.bodyText} onChange={(e) => setBody(e.target.value)} rows={4}
            style={{ ...input, width: "100%", fontFamily: "inherit", resize: "vertical" }} />
          {d.variables.length > 0 && (
            <div style={{ background: "#f7f8fc", border: "1px solid #e6e9f1", borderRadius: "8px", padding: "10px 12px" }}>
              <div style={{ fontSize: "11px", color: "#4a5670", fontWeight: 600, marginBottom: "6px" }}>Variables (Meta requires an example value for each)</div>
              {d.variables.map((v) => (
                <div key={v.index} style={{ display: "flex", gap: "8px", marginBottom: "6px", alignItems: "center" }}>
                  <span style={{ fontSize: "11px", color: "#8a94aa", width: "28px" }}>{"{{"}{v.index}{"}}"}</span>
                  <input placeholder="name (e.g. customer_name)" value={v.name} onChange={(e) => setVar(v.index, { name: e.target.value })} style={{ ...input, flex: 1 }} />
                  <input placeholder="example value" value={v.example} onChange={(e) => setVar(v.index, { example: e.target.value })} style={{ ...input, flex: 1 }} />
                </div>
              ))}
            </div>
          )}
          <input placeholder="Footer text (optional)" value={d.footerText} onChange={(e) => setD((p) => ({ ...p, footerText: e.target.value }))} style={{ ...input, width: "100%" }} />

          <div>
            <div style={{ fontSize: "11px", color: "#4a5670", fontWeight: 600, marginBottom: "6px" }}>Buttons</div>
            {d.buttons.map((b, i) => (
              <div key={i} style={{ display: "flex", gap: "6px", marginBottom: "6px", alignItems: "center", flexWrap: "wrap" }}>
                <select value={b.type} onChange={(e) => setButton(i, { type: e.target.value as WaButtonForm["type"] })} style={{ ...input, width: "120px" }}>
                  <option value="QUICK_REPLY">QUICK_REPLY</option>
                  <option value="URL">URL</option>
                  <option value="PHONE_NUMBER">PHONE_NUMBER</option>
                </select>
                <input placeholder="Button text" value={b.text} onChange={(e) => setButton(i, { text: e.target.value })} style={{ ...input, width: "140px" }} />
                {b.type === "URL" && (
                  <>
                    <input placeholder="https://... (end with {{1}} for dynamic)" value={b.url ?? ""} onChange={(e) => setButton(i, { url: e.target.value })} style={{ ...input, flex: 1, minWidth: "220px" }} />
                    {b.url?.trim().endsWith("{{1}}") && (
                      <input placeholder="example full URL" value={b.example ?? ""} onChange={(e) => setButton(i, { example: e.target.value })} style={{ ...input, flex: 1, minWidth: "180px" }} />
                    )}
                  </>
                )}
                {b.type === "PHONE_NUMBER" && (
                  <input placeholder="91XXXXXXXXXX" value={b.phone ?? ""} onChange={(e) => setButton(i, { phone: e.target.value })} style={{ ...input, width: "160px" }} />
                )}
                <button onClick={() => removeButton(i)} style={{ background: "none", border: "none", color: "#8a94aa", cursor: "pointer", fontSize: "16px" }}>×</button>
              </div>
            ))}
            <button onClick={addButton} style={{ background: "none", border: "1px dashed #d6dbe6", borderRadius: "6px", color: "#4a5670", cursor: "pointer", fontSize: "11px", padding: "4px 10px" }}>+ add button</button>
          </div>
        </div>
      )}

      {error && <div style={{ color: "#dc2f4a", fontSize: "12px", marginBottom: "10px" }}>{error}</div>}
      <div style={{ display: "flex", gap: "10px" }}>
        <button onClick={save} disabled={saving} style={btn(!saving)}>{saving ? "Saving…" : "Save"}</button>
        <button onClick={onCancel} style={{ ...btn(true), background: "#d6dbe6", color: "#4a5670" }}>Cancel</button>
      </div>
    </div>
  );
}

function Templates() {
  const [rows, setRows] = useState<Template[]>([]);
  const [loading, setLoading] = useState(true);
  const [formOpen, setFormOpen] = useState<"new" | string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [msg, setMsg] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [syncingAll, setSyncingAll] = useState(false);

  const load = useCallback(() => {
    fetch("/api/whatsapp/templates").then((r) => r.json()).then((d) => { setRows(d.templates ?? []); setLoading(false); });
  }, []);
  useEffect(load, [load]);

  const setRowMsg = (key: string, ok: boolean, text: string) => {
    setMsg((m) => ({ ...m, [key]: { ok, text } }));
    setTimeout(() => setMsg((m) => { const n = { ...m }; delete n[key]; return n; }), 6000);
  };

  const createTemplate = async (d: Draft): Promise<string | null> => {
    const r = await fetch("/api/whatsapp/templates", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(d) });
    const data = await r.json();
    if (!r.ok || !data.ok) return data.error ?? `HTTP ${r.status}`;
    setFormOpen(null);
    load();
    return null;
  };

  const editTemplate = async (d: Draft): Promise<string | null> => {
    const r = await fetch("/api/whatsapp/templates", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(d) });
    const data = await r.json();
    if (!r.ok || !data.ok) return data.error ?? `HTTP ${r.status}`;
    setFormOpen(null);
    load();
    return null;
  };

  const submit = async (key: string) => {
    setBusyKey(key);
    const r = await fetch("/api/whatsapp/templates/submit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
    const data = await r.json();
    setRowMsg(key, !!data.ok, data.ok ? "Submitted to Meta ✓" : `Submit failed: ${data.error}`);
    setBusyKey(null);
    load();
  };

  const refresh = async (key?: string) => {
    if (key) setBusyKey(key); else setSyncingAll(true);
    const r = await fetch("/api/whatsapp/templates/sync", { method: "POST" });
    const data = await r.json();
    if (key) setRowMsg(key, !!data.ok, data.ok ? `Synced (${data.updated} updated)` : `Sync failed: ${data.error}`);
    setBusyKey(null);
    setSyncingAll(false);
    load();
  };

  const remove = async (key: string) => {
    setBusyKey(key);
    const r = await fetch("/api/whatsapp/templates", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
    const data = await r.json();
    setBusyKey(null);
    if (data.metaError) setRowMsg(key, false, `Deleted locally, but Meta-side delete failed: ${data.metaError}`);
    load();
  };

  if (loading) return <Loading />;

  const toDraft = (t: Template): Draft => ({
    key: t.key, category: t.category, language: t.language, headerType: t.headerType, headerText: t.headerText,
    bodyText: t.bodyText, footerText: t.footerText, buttons: t.buttons, variables: t.variables, authConfig: t.authConfig ?? EMPTY_AUTH,
  });

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
        <button onClick={() => setFormOpen(formOpen === "new" ? null : "new")} style={btn(true)}>{formOpen === "new" ? "Cancel" : "+ New template"}</button>
        <button onClick={() => refresh()} disabled={syncingAll} style={{ ...btn(!syncingAll), background: "#4a54e1" }}>{syncingAll ? "Refreshing…" : "Refresh all statuses"}</button>
      </div>

      {formOpen === "new" && (
        <TemplateForm initial={EMPTY_DRAFT} locked={false} onSave={createTemplate} onCancel={() => setFormOpen(null)} />
      )}

      <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "12px" }}>
        {rows.map((t) => {
          const st = STATUS_STYLE[t.status] ?? STATUS_STYLE.DRAFT;
          const isBusy = busyKey === t.key;
          const rowMsg = msg[t.key];
          if (formOpen === t.key) {
            return (
              <div key={t.key} style={{ gridColumn: "1 / -1" }}>
                <TemplateForm initial={toDraft(t)} locked onSave={editTemplate} onCancel={() => setFormOpen(null)} />
              </div>
            );
          }
          return (
            <div key={t.key} style={{ ...card, padding: "16px 18px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
                <span style={{ fontSize: "13px", fontWeight: 600, color: "#101a33" }}>{t.key}</span>
                <span style={{ fontSize: "10px", fontWeight: 700, padding: "3px 8px", borderRadius: "20px", background: st.bg, color: st.color }}>{t.status}</span>
              </div>

              {t.category === "AUTHENTICATION" ? (
                <div style={{ background: "#0b141a", borderRadius: "8px", padding: "12px 14px", fontSize: "12px", color: "#8a94aa" }}>
                  Meta-generated OTP message · {t.authConfig?.otpType ?? "COPY_CODE"}
                </div>
              ) : (
                <div style={{ background: "#0b141a", borderRadius: "8px", padding: "12px 14px", fontSize: "12px", color: "#101a33", lineHeight: 1.5, whiteSpace: "pre-wrap" }}>
                  {t.preview}
                  {t.buttons.length > 0 && (
                    <div style={{ marginTop: "10px", borderTop: "1px solid #1e2b33", paddingTop: "8px", display: "flex", flexDirection: "column", gap: "4px" }}>
                      {t.buttons.map((b, i) => <div key={i} style={{ color: "#25D366", fontWeight: 600, textAlign: "center", fontSize: "12px" }}>{b.text}</div>)}
                    </div>
                  )}
                </div>
              )}

              <div style={{ fontSize: "10px", color: "#8a94aa", marginTop: "8px" }}>
                {t.category} · {t.language} · WA name: {t.metaName || "— (not yet submitted)"}
              </div>
              {t.status === "REJECTED" && t.rejectedReason && (
                <div style={{ fontSize: "11px", color: "#dc2f4a", marginTop: "6px", background: "rgba(220,38,38,0.08)", borderRadius: "6px", padding: "6px 8px" }}>
                  Rejected: {t.rejectedReason}
                </div>
              )}
              {rowMsg && (
                <div style={{ fontSize: "11px", color: rowMsg.ok ? "#25D366" : "#dc2f4a", marginTop: "6px" }}>{rowMsg.text}</div>
              )}

              <div style={{ display: "flex", gap: "8px", marginTop: "10px", flexWrap: "wrap" }}>
                {t.status === "DRAFT" && (
                  <>
                    <button onClick={() => setFormOpen(t.key)} disabled={isBusy} style={{ ...btn(!isBusy), background: "#4a54e1", padding: "5px 12px", fontSize: "11px" }}>Edit</button>
                    <button onClick={() => submit(t.key)} disabled={isBusy} style={{ ...btn(!isBusy), padding: "5px 12px", fontSize: "11px" }}>{isBusy ? "Submitting…" : "Submit for Approval"}</button>
                  </>
                )}
                {t.status === "REJECTED" && (
                  <>
                    <button onClick={() => setFormOpen(t.key)} disabled={isBusy} style={{ ...btn(!isBusy), background: "#4a54e1", padding: "5px 12px", fontSize: "11px" }}>Edit</button>
                    <button onClick={() => submit(t.key)} disabled={isBusy} style={{ ...btn(!isBusy), padding: "5px 12px", fontSize: "11px" }}>{isBusy ? "Resubmitting…" : "Resubmit"}</button>
                  </>
                )}
                {(t.status === "PENDING" || t.status === "APPROVED" || t.status === "PAUSED" || t.status === "DISABLED") && (
                  <button onClick={() => refresh(t.key)} disabled={isBusy} style={{ ...btn(!isBusy), background: "#4a54e1", padding: "5px 12px", fontSize: "11px" }}>{isBusy ? "Refreshing…" : "Refresh status"}</button>
                )}
                {(t.status === "PAUSED" || t.status === "DISABLED") && (
                  <button onClick={() => setFormOpen(t.key)} disabled={isBusy} style={{ ...btn(!isBusy), background: "#8a94aa", padding: "5px 12px", fontSize: "11px" }}>Edit (local)</button>
                )}
                <button onClick={() => remove(t.key)} disabled={isBusy} style={{ padding: "5px 12px", background: "none", border: "1px solid #e6e9f1", borderRadius: "6px", fontSize: "11px", color: "#dc2f4a", cursor: isBusy ? "default" : "pointer" }}>Delete</button>
              </div>
              {t.status === "APPROVED" && (
                <div style={{ fontSize: "10px", color: "#8a94aa", marginTop: "6px" }}>Approved templates can&apos;t be edited here — delete and create a new template to change content.</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Logs ──────────────────────────────────────────────────────────────────
interface Msg { id: number; phone: string; templateKey: string; trigger: string; orderName: string; status: string; error: string; body: string; createdAt: string; }
function Logs() {
  const [rows, setRows] = useState<Msg[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => { fetch("/api/whatsapp/messages").then((r) => r.json()).then((d) => { setRows(d.messages); setLoading(false); }); }, []);
  if (loading) return <Loading />;
  if (!rows.length) return <Empty text="No messages yet. Enable an automation or send a test from Settings." />;
  return (
    <div style={{ ...card, overflow: "hidden" }}>
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
          <thead><tr style={{ borderBottom: "1px solid #e6e9f1" }}>
            {["Time", "To", "Template", "Order", "Status"].map((h) => <th key={h} style={{ padding: "10px 14px", textAlign: "left", color: "#8a94aa", fontWeight: 600, whiteSpace: "nowrap" }}>{h}</th>)}
          </tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.id} style={{ borderBottom: "1px solid #e6e9f1" }} title={m.error || m.body}>
                <td style={{ padding: "10px 14px", color: "#8a94aa", whiteSpace: "nowrap" }}>{new Date(m.createdAt).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
                <td style={{ padding: "10px 14px", color: "#4a5670", fontFamily: "monospace" }}>{m.phone}</td>
                <td style={{ padding: "10px 14px", color: "#101a33" }}>{m.templateKey}</td>
                <td style={{ padding: "10px 14px", color: "#4a5670" }}>{m.orderName || "—"}</td>
                <td style={{ padding: "10px 14px" }}>
                  <span style={{ color: STATUS_COLOR[m.status] ?? "#4a5670", fontWeight: 600, textTransform: "capitalize" }}>{m.status}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── Settings ────────────────────────────────────────────────────────────────
function Settings({ onMode }: { onMode: (m: "live" | "mock") => void }) {
  const [s, setS] = useState<Record<string, string | boolean>>({});
  const [form, setForm] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState("");
  const [testTo, setTestTo] = useState("");
  const [testMsg, setTestMsg] = useState("");
  const [wh, setWh] = useState<Record<string, string> | null>(null);
  const [appSecretSet, setAppSecretSet] = useState(false);

  const load = useCallback(() => {
    fetch("/api/whatsapp/settings").then((r) => r.json()).then((d) => { setS(d.settings); onMode(d.mode); setWh(d.webhooks ?? null); setAppSecretSet(!!d.appSecretSet); });
  }, [onMode]);
  useEffect(load, [load]);

  const save = async () => {
    const r = await fetch("/api/whatsapp/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form) });
    const d = await r.json();
    onMode(d.mode);
    setSaved("Saved");
    setForm({});
    setTimeout(() => setSaved(""), 2000);
    load();
  };
  const sendTest = async () => {
    setTestMsg("Sending…");
    const r = await fetch("/api/whatsapp/test-send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: testTo, templateKey: "order_confirmed" }) });
    const d = await r.json();
    setTestMsg(d.ok ? `Sent ✓ ${d.mock ? "(test mode)" : ""}` : `Failed: ${d.error}`);
  };

  const field = (key: string, label: string, secret = false) => (
    <div style={{ marginBottom: "12px" }}>
      <label style={{ fontSize: "12px", color: "#4a5670", display: "block", marginBottom: "4px" }}>{label}</label>
      <input
        type={secret ? "password" : "text"}
        placeholder={secret ? (s[key] ? "•••••••• (set — leave blank to keep)" : "not set") : ""}
        value={form[key] ?? (secret ? "" : (s[key] as string) ?? "")}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        style={{ ...input, width: "100%" }}
      />
    </div>
  );

  return (
    <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px", alignItems: "start" }}>
      <div style={{ ...card, padding: "18px 20px" }}>
        <div style={{ fontSize: "13px", fontWeight: 600, color: "#101a33", marginBottom: "14px" }}>WhatsApp Business API credentials</div>
        {field("wa_display_number", "Business phone number (display)")}
        {field("wa_phone_id", "Phone number ID")}
        {field("wa_waba_id", "WhatsApp Business Account ID")}
        {field("wa_token", "Permanent access token", true)}
        {field("wa_app_secret", "App secret (webhook)", true)}
        {field("wa_verify_token", "Webhook verify token")}
        <div style={{ display: "flex", gap: "10px", alignItems: "center", marginTop: "6px" }}>
          <button onClick={save} style={btn(true)}>Save credentials</button>
          {saved && <span style={{ fontSize: "12px", color: "#25D366", fontWeight: 600 }}>{saved}</span>}
        </div>
      </div>
      <div style={{ ...card, padding: "18px 20px" }}>
        <div style={{ fontSize: "13px", fontWeight: 600, color: "#101a33", marginBottom: "6px" }}>Send a test</div>
        <div style={{ fontSize: "12px", color: "#4a5670", marginBottom: "12px", lineHeight: 1.5 }}>
          Fires the <b>order_confirmed</b> template with sample data. Works in test mode too (simulated + logged).
        </div>
        <input placeholder="Phone e.g. 9876543210" value={testTo} onChange={(e) => setTestTo(e.target.value)} style={{ ...input, width: "100%", marginBottom: "10px" }} />
        <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
          <button data-live-only onClick={sendTest} disabled={!testTo} style={btn(!!testTo)}>Send test</button>
          {testMsg && <span style={{ fontSize: "12px", color: "#4a5670" }}>{testMsg}</span>}
        </div>
      </div>
      {wh && (
        <div style={{ ...card, padding: "18px 20px", gridColumn: "1 / -1" }}>
          <div style={{ fontSize: "13px", fontWeight: 600, color: "#101a33", marginBottom: "4px" }}>Webhook setup</div>
          <div style={{ fontSize: "12px", color: "#4a5670", marginBottom: "12px", lineHeight: 1.5 }}>
            Paste these into Meta and Fastrr. Delivery receipts and the COD Confirm / Cancel buttons need the Meta webhook,
            and Meta posts are refused until the app secret is set{appSecretSet ? "" : " (not set yet)"}.
          </div>
          {[
            ["Meta → WhatsApp → Configuration: Callback URL", wh.meta],
            ["Meta: Verify token", (s.wa_verify_token as string) || "set a verify token above first"],
            ["Fastrr → Webhooks → Abandoned Cart: URL", wh.fastrr],
            ["Fastrr: Authorization header", wh.fastrrAuthHeader],
          ].map(([label, value]) => (
            <div key={label} style={{ marginBottom: "10px" }}>
              <div style={{ fontSize: "11px", color: "#8a94aa", marginBottom: "3px" }}>{label}</div>
              <div style={{ ...input, fontFamily: "monospace", fontSize: "12px", wordBreak: "break-all", userSelect: "all" }}>{value}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Campaigns ─────────────────────────────────────────────────────────────
interface Campaign { id: number; name: string; templateKey: string; status: string; totalCount: number; sentCount: number; failedCount: number; }
interface Audience { key: string; label: string; count: number; }
interface CampaignTpl { key: string; variables: { name: string; example: string }[]; }
function Campaigns() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [audiences, setAudiences] = useState<Audience[]>([]);
  const [templates, setTemplates] = useState<CampaignTpl[]>([]);
  const [name, setName] = useState("");
  const [tpl, setTpl] = useState("");
  const [audience, setAudience] = useState("opted_in");
  const [vars, setVars] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    fetch("/api/whatsapp/campaigns").then((r) => r.json()).then((d) => {
      setCampaigns(d.campaigns); setAudiences(d.audiences); setTemplates(d.templates);
      if (!tpl && d.templates[0]) setTpl(d.templates[0].key);
    });
  }, [tpl]);
  useEffect(load, [load]);

  const activeTpl = templates.find((t) => t.key === tpl);
  const audCount = audiences.find((a) => a.key === audience)?.count ?? 0;

  const create = async (send: boolean) => {
    if (!name || !tpl) return;
    setBusy(true);
    const r = await fetch("/api/whatsapp/campaigns", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, templateKey: tpl, audience, vars }) });
    const d = await r.json();
    if (send && d.id) await fetch("/api/whatsapp/campaigns/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: d.id }) });
    setName(""); setVars({}); setBusy(false); load();
  };

  return (
    <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "360px 1fr", gap: "12px", alignItems: "start" }}>
      <div style={{ ...card, padding: "18px 20px" }}>
        <div style={{ fontSize: "13px", fontWeight: 600, color: "#101a33", marginBottom: "14px" }}>New broadcast</div>
        <input placeholder="Campaign name" value={name} onChange={(e) => setName(e.target.value)} style={{ ...input, width: "100%", marginBottom: "10px" }} />
        <label style={{ fontSize: "11px", color: "#4a5670", display: "block", marginBottom: "4px" }}>Template</label>
        <select value={tpl} onChange={(e) => setTpl(e.target.value)} style={{ ...input, width: "100%", marginBottom: "10px" }}>
          {templates.map((t) => <option key={t.key} value={t.key}>{t.key}</option>)}
          {!templates.length && <option value="">No marketing templates</option>}
        </select>
        <label style={{ fontSize: "11px", color: "#4a5670", display: "block", marginBottom: "4px" }}>Audience</label>
        <select value={audience} onChange={(e) => setAudience(e.target.value)} style={{ ...input, width: "100%", marginBottom: "10px" }}>
          {audiences.map((a) => <option key={a.key} value={a.key}>{a.label} ({a.count})</option>)}
        </select>
        {activeTpl?.variables.map((v) => (
          <div key={v.name} style={{ marginBottom: "10px" }}>
            <label style={{ fontSize: "11px", color: "#4a5670", display: "block", marginBottom: "4px" }}>{v.name}</label>
            <input placeholder={v.example} value={vars[v.name] ?? ""} onChange={(e) => setVars((p) => ({ ...p, [v.name]: e.target.value }))} style={{ ...input, width: "100%" }} />
          </div>
        ))}
        <div style={{ display: "flex", gap: "8px", marginTop: "4px" }}>
          <button onClick={() => create(false)} disabled={busy || !name || !tpl} style={btn(!busy && !!name && !!tpl)}>Save draft</button>
          <button data-live-only onClick={() => create(true)} disabled={busy || !name || !tpl || !audCount} style={btn(!busy && !!name && !!tpl && !!audCount)}>Send to {audCount}</button>
        </div>
      </div>

      <div style={{ ...card, overflow: "hidden" }}>
        <div style={{ padding: "14px 18px", borderBottom: "1px solid #e6e9f1", fontSize: "13px", fontWeight: 600, color: "#101a33" }}>Campaigns</div>
        {!campaigns.length ? <Empty text="No campaigns yet." /> : (
          <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
            <thead><tr style={{ borderBottom: "1px solid #e6e9f1" }}>
              {["Name", "Template", "Status", "Sent", "Failed"].map((h) => <th key={h} style={{ padding: "10px 14px", textAlign: "left", color: "#8a94aa", fontWeight: 600 }}>{h}</th>)}
            </tr></thead>
            <tbody>
              {campaigns.map((c) => (
                <tr key={c.id} style={{ borderBottom: "1px solid #e6e9f1" }}>
                  <td style={{ padding: "10px 14px", color: "#101a33", fontWeight: 600 }}>{c.name}</td>
                  <td style={{ padding: "10px 14px", color: "#4a5670" }}>{c.templateKey}</td>
                  <td style={{ padding: "10px 14px", color: c.status === "sent" ? "#25D366" : "#4a5670", textTransform: "capitalize" }}>{c.status}</td>
                  <td style={{ padding: "10px 14px", color: "#101a33" }}>{c.sentCount}/{c.totalCount}</td>
                  <td style={{ padding: "10px 14px", color: c.failedCount ? "#dc2f4a" : "#8a94aa" }}>{c.failedCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Contacts ────────────────────────────────────────────────────────────────
interface Contact { phone: string; raw: string; name: string | null; optedIn: boolean; lastOrderAt: string | null; }
function Contacts() {
  const [rows, setRows] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(true);
  const load = useCallback(() => { fetch("/api/whatsapp/contacts").then((r) => r.json()).then((d) => { setRows(d.contacts); setLoading(false); }); }, []);
  useEffect(load, [load]);
  const toggle = async (c: Contact) => {
    setRows((p) => p.map((r) => (r.raw === c.raw ? { ...r, optedIn: !c.optedIn } : r)));
    await fetch("/api/whatsapp/contacts", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: c.raw, optedIn: !c.optedIn }) });
  };
  if (loading) return <Loading />;
  if (!rows.length) return <Empty text="No contacts yet. They're captured automatically from orders." />;
  return (
    <div style={{ ...card, overflow: "hidden" }}>
      <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
        <thead><tr style={{ borderBottom: "1px solid #e6e9f1" }}>
          {["Name", "Phone", "Last order", "Opted in"].map((h) => <th key={h} style={{ padding: "10px 14px", textAlign: "left", color: "#8a94aa", fontWeight: 600 }}>{h}</th>)}
        </tr></thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.raw} style={{ borderBottom: "1px solid #e6e9f1" }}>
              <td style={{ padding: "10px 14px", color: "#101a33" }}>{c.name || "—"}</td>
              <td style={{ padding: "10px 14px", color: "#4a5670", fontFamily: "monospace" }}>{c.phone}</td>
              <td style={{ padding: "10px 14px", color: "#8a94aa" }}>{c.lastOrderAt ? new Date(c.lastOrderAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "2-digit" }) : "—"}</td>
              <td style={{ padding: "10px 14px" }}><Switch on={c.optedIn} onChange={() => toggle(c)} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}

// ── Voice Agent (Sarvam) manual-share queue ─────────────────────────────────
// send-product-link (app/api/voice-agent/send-product-link) can't send
// WhatsApp itself yet (no approved template — see CLAUDE.md Gotchas), so it
// just queues the request here for a staff member to send by hand and mark
// done. See prisma/schema.prisma's VoiceAgentPendingShare.
interface PendingShare {
  id: number; phone: string; productUrl: string; productName: string | null;
  orderId: string | null; status: string; createdAt: string; doneAt: string | null; doneBy: string | null;
}
function VoiceAgentShares() {
  const [rows, setRows] = useState<PendingShare[]>([]);
  const [loading, setLoading] = useState(true);
  const [showDone, setShowDone] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    fetch(`/api/pending-shares${showDone ? "" : "?status=pending"}`)
      .then((r) => r.json())
      .then((d) => { setRows(d.shares ?? []); setLoading(false); });
  }, [showDone]);
  useEffect(() => { load(); }, [load]);

  const markDone = async (id: number) => {
    setBusyId(id);
    await fetch("/api/pending-shares", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
    setBusyId(null);
    load();
  };

  const pendingCount = rows.filter((r) => r.status === "pending").length;

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
        <div style={{ fontSize: "13px", color: "#4a5670" }}>
          Links the voice agent promised a customer, waiting for a staff member to actually send via WhatsApp. {pendingCount > 0 && <strong style={{ color: "#b45309" }}>{pendingCount} pending</strong>}
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "#4a5670", cursor: "pointer" }}>
          <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Show done
        </label>
      </div>
      {loading ? <Loading /> : rows.length === 0 ? <Empty text="No pending shares — nothing queued from the voice agent right now." /> : (
        <div style={{ ...card, overflow: "hidden" }}>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
              <thead><tr style={{ borderBottom: "1px solid #e6e9f1" }}>
                {["Requested", "Phone", "Product", "Order", "Status", ""].map((h) => <th key={h} style={{ padding: "10px 14px", textAlign: "left", color: "#8a94aa", fontWeight: 600, whiteSpace: "nowrap" }}>{h}</th>)}
              </tr></thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id} style={{ borderBottom: "1px solid #e6e9f1" }}>
                    <td style={{ padding: "10px 14px", color: "#8a94aa", whiteSpace: "nowrap" }}>{new Date(s.createdAt).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
                    <td style={{ padding: "10px 14px", color: "#4a5670", fontFamily: "monospace" }}>{s.phone}</td>
                    <td style={{ padding: "10px 14px", color: "#101a33" }}>
                      <a href={s.productUrl} target="_blank" rel="noreferrer" style={{ color: "#25D366" }}>{s.productName || s.productUrl}</a>
                    </td>
                    <td style={{ padding: "10px 14px", color: "#4a5670" }}>{s.orderId || "—"}</td>
                    <td style={{ padding: "10px 14px" }}>
                      <span style={{ color: s.status === "done" ? "#0f9960" : "#b45309", fontWeight: 600, textTransform: "capitalize" }}>{s.status}</span>
                      {s.doneBy && <span style={{ color: "#8a94aa" }}> ({s.doneBy})</span>}
                    </td>
                    <td style={{ padding: "10px 14px" }}>
                      {s.status === "pending" && (
                        <button onClick={() => markDone(s.id)} disabled={busyId === s.id} style={btn(busyId !== s.id)}>
                          {busyId === s.id ? "…" : "Mark sent"}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ── little bits ─────────────────────────────────────────────────────────────
function Switch({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button onClick={() => onChange(!on)} style={{
      width: "38px", height: "22px", borderRadius: "12px", border: "none", cursor: "pointer",
      background: on ? "#25D366" : "#d6dbe6", position: "relative", flexShrink: 0, transition: "background .15s",
    }}>
      <span style={{ position: "absolute", top: "3px", left: on ? "19px" : "3px", width: "16px", height: "16px", borderRadius: "50%", background: "#ffffff", transition: "left .15s" }} />
    </button>
  );
}
function Loading() { return <div style={{ padding: "32px", textAlign: "center", color: "#8a94aa" }}>Loading…</div>; }
function Empty({ text }: { text: string }) { return <div style={{ ...card, padding: "32px", textAlign: "center", color: "#8a94aa", fontSize: "13px" }}>{text}</div>; }
