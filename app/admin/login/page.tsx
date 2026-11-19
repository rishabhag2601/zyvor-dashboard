"use client";
import { useState } from "react";
import { AuthShell, AuthField, AuthButton, AuthNote, postJson, useSubmit } from "@/app/components/AuthShell";

// Platform team login (admins and onboarding managers). Not a store login.
export default function AdminLoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"login" | "reset">("login");
  const [sent, setSent] = useState("");
  const { busy, error, run } = useSubmit();
  return (
    <AuthShell title="Platform console" subtitle={mode === "login" ? "For the onboarding team. Store owners log in at /login." : "We'll email you a link to set a password."}>
      {error && <AuthNote kind="error">{error}</AuthNote>}
      {sent && <AuthNote kind="ok">{sent}</AuthNote>}
      {mode === "login" ? (
        <form onSubmit={(e) => { e.preventDefault(); run(async () => { await postJson("/api/admin/login", { email, password }); window.location.href = "/admin"; }); }}>
          <AuthField label="Email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <AuthField label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          <AuthButton type="submit" busy={busy}>Log in</AuthButton>
        </form>
      ) : (
        !sent && (
          <form onSubmit={(e) => { e.preventDefault(); run(async () => setSent((await postJson<{ message: string }>("/api/admin/reset", { email })).message)); }}>
            <AuthField label="Email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            <AuthButton type="submit" busy={busy}>Send link</AuthButton>
          </form>
        )
      )}
      <p style={{ marginTop: 16, fontSize: 13, textAlign: "center" }}>
        <button type="button" className="setup-link" onClick={() => { setMode(mode === "login" ? "reset" : "login"); setSent(""); }}>
          {mode === "login" ? "Set or reset password" : "Back to log in"}
        </button>
      </p>
    </AuthShell>
  );
}
