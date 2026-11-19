"use client";
import { useState } from "react";
import { AuthShell, AuthField, AuthButton, AuthNote, AuthLinks, postJson, useSubmit } from "@/app/components/AuthShell";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState("");
  const { busy, error, run } = useSubmit();
  return (
    <AuthShell title="Reset your password" subtitle="We'll email you a link to choose a new password.">
      {error && <AuthNote kind="error">{error}</AuthNote>}
      {sent ? (
        <AuthNote kind="ok">{sent}</AuthNote>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); run(async () => setSent((await postJson<{ message: string }>("/api/auth/forgot-password", { email })).message)); }}>
          <AuthField label="Work email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <AuthButton type="submit" busy={busy}>Send reset link</AuthButton>
        </form>
      )}
      <AuthLinks links={[{ href: "/login", label: "Back to log in" }]} />
    </AuthShell>
  );
}
