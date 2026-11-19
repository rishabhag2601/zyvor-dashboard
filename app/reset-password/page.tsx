"use client";
import { useState } from "react";
import { AuthShell, AuthField, AuthButton, AuthNote, AuthLinks, postJson, useSubmit } from "@/app/components/AuthShell";

export default function ResetPasswordPage() {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [done, setDone] = useState(false);
  const { busy, error, run } = useSubmit();
  return (
    <AuthShell title="Choose a new password">
      {error && <AuthNote kind="error">{error}</AuthNote>}
      {done ? (
        <AuthNote kind="ok">Password changed. You can log in now.</AuthNote>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              if (password !== confirm) throw new Error("The two passwords don't match");
              const token = new URLSearchParams(window.location.search).get("token") ?? "";
              await postJson("/api/auth/reset-password", { token, password });
              setDone(true);
            });
          }}
        >
          <AuthField label="New password" type="password" autoComplete="new-password" minLength={10} required value={password} onChange={(e) => setPassword(e.target.value)} hint="At least 10 characters" />
          <AuthField label="Repeat it" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          <AuthButton type="submit" busy={busy}>Save password</AuthButton>
        </form>
      )}
      <AuthLinks links={[{ href: "/login", label: "Log in" }]} />
    </AuthShell>
  );
}
