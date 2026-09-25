"use client";
import { useState } from "react";
import { Assistant } from "next/font/google";

// Matches the real Zyvor brand system already established for the public-facing
// track.zyvor.fashion page (see app/track/page.tsx) — same font, same dark/silver
// language taken straight from the actual logo asset (public/zyvor-logo-sm.png:
// a chrome "Z" monogram on black). This is the branded front door, so it leans
// on that identity rather than the dashboard's internal navy/white theme, which
// stays completely untouched — this file only affects the login pages.
// Shared by /zyvor-login and /towish-login since 2026-09-25 (per-brand user
// systems, lib/zyvorAuth.ts): `brand` picks the logo, the API brand field and
// where a successful login lands.
const assistant = Assistant({ subsets: ["latin"], weight: ["400", "500", "600", "700"] });

const C = {
  fieldBg: "rgba(255,255,255,0.045)",
  fieldBorder: "rgba(255,255,255,0.12)",
  fieldBorderFocus: "rgba(226,230,236,0.6)",
  fg: "#f5f5f7",
  fgMuted: "rgba(245,245,247,0.56)",
  fgFaint: "rgba(245,245,247,0.34)",
  panelBorder: "rgba(255,255,255,0.09)",
  silverFrom: "#f3f3f5",
  silverTo: "#b7bcc6",
  silverText: "#15161a",
  danger: "#fca5a5",
  dangerBg: "rgba(248,113,113,0.10)",
  dangerBorder: "rgba(248,113,113,0.28)",
  success: "#8fe3bd",
  successBg: "rgba(110,231,183,0.09)",
  successBorder: "rgba(110,231,183,0.26)",
};

// One shared scoped stylesheet for the handful of things inline styles truly
// can't express — placeholder color and the browser's autofill repaint (which
// otherwise forces a white input on a dark theme). Everything else (hover,
// focus, tab state) is done the same way the rest of this codebase already
// does it: plain onMouseEnter/onFocus handlers, not CSS pseudo-classes.
function LoginChrome() {
  return (
    <style>{`
      .zyvor-login-field::placeholder { color: ${C.fgFaint}; }
      .zyvor-login-field:-webkit-autofill,
      .zyvor-login-field:-webkit-autofill:focus {
        -webkit-text-fill-color: ${C.fg};
        -webkit-box-shadow: 0 0 0 1000px rgba(30,30,34,0.9) inset;
        caret-color: ${C.fg};
      }
    `}</style>
  );
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <label style={{ display: "block", fontSize: "11px", color: C.fgMuted, marginBottom: "8px", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.08em" }}>
      {children}
    </label>
  );
}

function Field(props: React.InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  const { label, style, ...rest } = props;
  const [focused, setFocused] = useState(false);
  return (
    <div>
      <FieldLabel>{label}</FieldLabel>
      <input
        {...rest}
        onFocus={(e) => { setFocused(true); rest.onFocus?.(e); }}
        onBlur={(e) => { setFocused(false); rest.onBlur?.(e); }}
        className="zyvor-login-field"
        style={{
          width: "100%",
          background: C.fieldBg,
          border: `1px solid ${focused ? C.fieldBorderFocus : C.fieldBorder}`,
          borderRadius: "10px",
          padding: "13px 14px",
          color: C.fg,
          fontSize: "15px",
          outline: "none",
          boxSizing: "border-box",
          fontFamily: "inherit",
          transition: "border-color 0.15s ease, box-shadow 0.15s ease",
          boxShadow: focused ? "0 0 0 3px rgba(226,230,236,0.08)" : "none",
          ...style,
        }}
      />
    </div>
  );
}

function PrimaryButton({ children, disabled, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const [hover, setHover] = useState(false);
  return (
    <button
      {...rest}
      disabled={disabled}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        width: "100%",
        padding: "14px",
        borderRadius: "10px",
        border: "none",
        background: disabled ? "rgba(255,255,255,0.10)" : `linear-gradient(135deg, ${hover ? "#ffffff" : C.silverFrom}, ${C.silverTo})`,
        color: disabled ? C.fgFaint : C.silverText,
        fontSize: "14.5px",
        fontWeight: 700,
        letterSpacing: "0.02em",
        cursor: disabled ? "default" : "pointer",
        fontFamily: "inherit",
        transition: "background 0.18s ease, transform 0.12s ease",
        transform: hover && !disabled ? "translateY(-1px)" : "none",
        boxShadow: hover && !disabled ? "0 6px 20px rgba(255,255,255,0.12)" : "none",
      }}
    >
      {children}
    </button>
  );
}

function GhostLinkButton({ children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const [hover, setHover] = useState(false);
  return (
    <button
      {...rest}
      type="button"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        background: "none",
        border: "none",
        color: hover ? C.fg : C.fgMuted,
        fontSize: "12.5px",
        fontWeight: 600,
        cursor: "pointer",
        padding: 0,
        fontFamily: "inherit",
        transition: "color 0.15s ease",
        textAlign: "center",
      }}
    >
      {children}
    </button>
  );
}

function AlertBox({ tone, children }: { tone: "error" | "success"; children: React.ReactNode }) {
  const isError = tone === "error";
  return (
    <div
      style={{
        background: isError ? C.dangerBg : C.successBg,
        border: `1px solid ${isError ? C.dangerBorder : C.successBorder}`,
        borderRadius: "10px",
        padding: "11px 13px",
        fontSize: "13px",
        color: isError ? C.danger : C.success,
        lineHeight: 1.4,
      }}
    >
      {children}
    </div>
  );
}

function MethodTabs({ method, onChange }: { method: "password" | "otp"; onChange: (m: "password" | "otp") => void }) {
  const tabStyle = (active: boolean): React.CSSProperties => ({
    flex: 1,
    padding: "9px 0",
    borderRadius: "8px",
    border: "none",
    background: active ? `linear-gradient(135deg, ${C.silverFrom}, ${C.silverTo})` : "transparent",
    color: active ? C.silverText : C.fgMuted,
    fontSize: "13px",
    fontWeight: 600,
    cursor: "pointer",
    fontFamily: "inherit",
    transition: "background 0.18s ease, color 0.18s ease",
  });
  return (
    <div style={{ display: "flex", gap: "4px", background: "rgba(255,255,255,0.045)", border: `1px solid ${C.panelBorder}`, borderRadius: "11px", padding: "4px", marginBottom: "28px" }}>
      <button type="button" style={tabStyle(method === "password")} onClick={() => onChange("password")}>Password</button>
      <button type="button" style={tabStyle(method === "otp")} onClick={() => onChange("otp")}>Email Code</button>
    </div>
  );
}

function PasswordForm({ brand }: { brand: LoginBrand }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/zyvor-auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, brand }),
      });
      if (res.ok) {
        window.location.href = `/${brand}`;
        return;
      } else {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? "Invalid email or password");
      }
    } catch {
      setError("Something went wrong. Try again.");
    }
    setLoading(false);
  }

  return (
    <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
      <Field label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required placeholder={BRANDS[brand].emailHint} />
      <Field label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required placeholder="Enter password" />
      {error && <AlertBox tone="error">{error}</AlertBox>}
      <PrimaryButton type="submit" disabled={loading}>{loading ? "Signing in…" : "Sign In"}</PrimaryButton>
    </form>
  );
}

function OtpForm({ brand }: { brand: LoginBrand }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [loading, setLoading] = useState(false);

  async function requestCode(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    setInfo("");
    try {
      const res = await fetch("/api/zyvor-auth/otp/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, brand }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setStep("code");
        setInfo("If this is a valid account, a code was sent. Check your email.");
      } else {
        setError(data.error ?? "Something went wrong. Try again.");
      }
    } catch {
      setError("Something went wrong. Try again.");
    }
    setLoading(false);
  }

  async function verifyCode(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/zyvor-auth/otp/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, code, brand }),
      });
      if (res.ok) {
        window.location.href = `/${brand}`;
        return;
      } else {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? "Invalid or expired code");
      }
    } catch {
      setError("Something went wrong. Try again.");
    }
    setLoading(false);
  }

  if (step === "email") {
    return (
      <form onSubmit={requestCode} style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
        <Field label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required placeholder={BRANDS[brand].emailHint} />
        {error && <AlertBox tone="error">{error}</AlertBox>}
        <PrimaryButton type="submit" disabled={loading}>{loading ? "Sending…" : "Send Code"}</PrimaryButton>
      </form>
    );
  }

  return (
    <form onSubmit={verifyCode} style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
      {info && <AlertBox tone="success">{info}</AlertBox>}
      <Field
        label="6-digit code"
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
        required
        placeholder="000000"
        style={{ fontSize: "22px", letterSpacing: "8px", textAlign: "center", fontWeight: 600 }}
      />
      {error && <AlertBox tone="error">{error}</AlertBox>}
      <PrimaryButton type="submit" disabled={loading || code.length !== 6}>{loading ? "Verifying…" : "Verify & Sign In"}</PrimaryButton>
      <GhostLinkButton onClick={() => { setStep("email"); setCode(""); setError(""); }}>Use a different email</GhostLinkButton>
    </form>
  );
}

export type LoginBrand = "zyvor" | "towish";
const BRANDS: Record<LoginBrand, { name: string; logo: string; emailHint: string }> = {
  zyvor: { name: "Zyvor", logo: "/zyvor-logo-sm.png", emailHint: "you@zyvor.fashion" },
  towish: { name: "ToWish", logo: "/towish-logo.png", emailHint: "you@towish.in" },
};

export default function BrandLogin({ brand }: { brand: LoginBrand }) {
  const [method, setMethod] = useState<"password" | "otp">("password");

  return (
    <div
      className={assistant.className}
      style={{
        minHeight: "100vh",
        background:
          "radial-gradient(ellipse 900px 520px at 50% -8%, rgba(255,255,255,0.07), transparent 60%), " +
          "radial-gradient(ellipse 640px 640px at 105% 105%, rgba(190,196,210,0.06), transparent 60%), " +
          "#08080a",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "24px",
      }}
    >
      <LoginChrome />
      <div
        style={{
          background: "rgba(20,20,23,0.72)",
          backdropFilter: "blur(18px)",
          WebkitBackdropFilter: "blur(18px)",
          border: `1px solid ${C.panelBorder}`,
          borderRadius: "22px",
          padding: "40px 32px",
          width: "100%",
          maxWidth: "408px",
          boxSizing: "border-box",
          boxShadow: "0 24px 70px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.04)",
        }}
      >
        <div style={{ textAlign: "center", marginBottom: "30px" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={BRANDS[brand].logo}
            alt={BRANDS[brand].name}
            width={84}
            height={84}
            style={{ width: "84px", height: "84px", marginBottom: "18px", display: "inline-block" }}
          />
          <div style={{ fontSize: "13.5px", color: C.fgMuted, letterSpacing: "0.02em" }}>Sign in to the {BRANDS[brand].name} dashboard</div>
        </div>

        <MethodTabs method={method} onChange={setMethod} />

        {method === "password" ? <PasswordForm brand={brand} /> : <OtpForm brand={brand} />}
      </div>
    </div>
  );
}
