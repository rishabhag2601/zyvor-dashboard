"use client";
import { useEffect, useState } from "react";
import { AuthShell, AuthNote, AuthLinks, postJson } from "@/app/components/AuthShell";
import { JUST_VERIFIED_KEY } from "@/app/[store]/EmailVerifiedCelebration";

export default function VerifyEmailPage() {
  const [state, setState] = useState<{ kind: "busy" } | { kind: "ok"; store: string } | { kind: "error"; message: string }>({ kind: "busy" });
  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("token") ?? "";
    postJson<{ store: string }>("/api/auth/verify-email", { token })
      .then((d) => {
        setState({ kind: "ok", store: d.store });
        // The dashboard shows balloons once for this flag, then clears it.
        try { localStorage.setItem(JUST_VERIFIED_KEY(d.store), "1"); } catch {}
        setTimeout(() => window.location.assign(`/${d.store}`), 2500);
      })
      .catch((err: Error) => setState({ kind: "error", message: err.message }));
  }, []);
  return (
    <AuthShell title="Confirm your email">
      {state.kind === "busy" && <p style={{ fontSize: "14px", color: "var(--muted)" }}>Checking your link…</p>}
      {state.kind === "ok" && <AuthNote kind="ok">Email confirmed. Taking you to your dashboard…</AuthNote>}
      {state.kind === "error" && <AuthNote kind="error">{state.message} Log in and use “Resend email” on the banner.</AuthNote>}
      <AuthLinks links={[{ href: state.kind === "ok" ? `/${state.store}` : "/login", label: state.kind === "ok" ? "Open your dashboard" : "Log in" }]} />
    </AuthShell>
  );
}
