"use client";
import { useState } from "react";
import { AuthShell, AuthField, AuthButton, AuthNote, AuthLinks, postJson, useSubmit } from "@/app/components/AuthShell";

export default function UnifiedLogin({ store }: { store?: string }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, run } = useSubmit();

  return (
    <AuthShell title="Log in" subtitle="Use the email and password of your store account.">
      {error && <AuthNote kind="error">{error}</AuthNote>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const d = await postJson<{ redirect: string }>("/api/auth/unified-login", { email, password, store });
            window.location.href = d.redirect;
          });
        }}
      >
        <AuthField label="Work email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <AuthField label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <AuthButton type="submit" busy={busy}>{busy ? "Logging in…" : "Log in"}</AuthButton>
      </form>
      <AuthLinks links={[{ href: "/forgot-password", label: "Forgot password?" }, { href: "/signup", label: "Create an account" }]} />
      <div style={{ marginTop: "14px", fontSize: "12px", color: "var(--muted)" }}>
        Shukham team? <a href="/login?store=shukham" style={{ color: "var(--accent-text)" }}>Shared password login</a>
      </div>
    </AuthShell>
  );
}
