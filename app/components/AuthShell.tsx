"use client";
import Link from "next/link";
import { useState } from "react";

// Frame + form parts shared by the public auth pages (unified login, signup,
// verify email, password reset). Light card on the page background, design
// tokens from globals.css.
export function AuthShell({ title, subtitle, children, wide }: { title: string; subtitle?: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div style={{ minHeight: "100vh", background: "var(--bg-page)", display: "flex", alignItems: "center", justifyContent: "center", padding: "32px 16px" }}>
      <div style={{ width: "100%", maxWidth: wide ? "560px" : "400px", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "14px", padding: "32px 28px", boxSizing: "border-box" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "22px" }}>
          <div style={{ width: "30px", height: "30px", borderRadius: "8px", background: "var(--primary-btn)", borderBottom: "2px solid var(--accent)", color: "var(--surface)", fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", fontSize: "14px" }}>D</div>
          <div style={{ fontSize: "13px", fontWeight: 600, color: "var(--muted)" }}>Store Dashboard</div>
        </div>
        <h1 style={{ fontFamily: "var(--font-forged), var(--font-sans)", fontSize: "24px", fontWeight: 800, color: "var(--ink)", margin: "0 0 4px" }}>{title}</h1>
        {subtitle && <p style={{ fontSize: "13px", color: "var(--muted)", margin: "0 0 22px", lineHeight: 1.5 }}>{subtitle}</p>}
        {children}
      </div>
    </div>
  );
}

export function AuthField(props: React.InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }) {
  const { label, hint, style, ...rest } = props;
  return (
    <label style={{ display: "block", marginBottom: "14px" }}>
      <span style={{ display: "block", fontSize: "12px", fontWeight: 600, color: "var(--ink-2)", marginBottom: "6px" }}>{label}</span>
      <input
        {...rest}
        style={{ width: "100%", boxSizing: "border-box", border: "1px solid var(--border-strong)", borderRadius: "9px", padding: "10px 12px", fontSize: "14px", color: "var(--ink)", background: "var(--surface)", ...style }}
      />
      {hint && <span style={{ display: "block", fontSize: "11px", color: "var(--muted)", marginTop: "4px" }}>{hint}</span>}
    </label>
  );
}

export function AuthSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <label style={{ display: "block", marginBottom: "14px" }}>
      <span style={{ display: "block", fontSize: "12px", fontWeight: 600, color: "var(--ink-2)", marginBottom: "6px" }}>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} style={{ width: "100%", border: "1px solid var(--border-strong)", borderRadius: "9px", padding: "10px 12px", fontSize: "14px", color: "var(--ink)", background: "var(--surface)" }}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}

export function AuthButton({ children, busy, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean }) {
  return (
    <button
      {...rest}
      disabled={busy || rest.disabled}
      style={{ width: "100%", background: "var(--primary-btn)", color: "var(--surface)", border: "none", boxShadow: "inset 0 -2px 0 var(--accent)", borderRadius: "9px", padding: "11px 14px", fontSize: "14px", fontWeight: 600, cursor: busy ? "wait" : "pointer", opacity: busy || rest.disabled ? 0.7 : 1, marginTop: "4px" }}
    >
      {children}
    </button>
  );
}

export function AuthNote({ kind, children }: { kind: "error" | "ok"; children: React.ReactNode }) {
  const c = kind === "error" ? { bg: "var(--danger-bg)", fg: "var(--danger)", b: "var(--danger-bg)" } : { bg: "var(--success-bg)", fg: "var(--success)", b: "var(--success-bg)" };
  return <div style={{ background: c.bg, color: c.fg, border: `1px solid ${c.b}`, borderRadius: "9px", padding: "10px 12px", fontSize: "13px", marginBottom: "14px" }}>{children}</div>;
}

export function AuthLinks({ links }: { links: { href: string; label: string }[] }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "8px", marginTop: "18px", fontSize: "13px" }}>
      {links.map((l) => <Link key={l.href} href={l.href} style={{ color: "var(--accent-text)", textDecoration: "none", fontWeight: 600 }}>{l.label}</Link>)}
    </div>
  );
}

// POST JSON, return the parsed body or throw with the server's error text.
export async function postJson<T = Record<string, unknown>>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
  return data as T;
}

export function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusy(false);
  }
  return { busy, error, run };
}
