"use client";
import { useEffect, useState } from "react";
import { AuthShell, AuthField, AuthSelect, AuthButton, AuthNote, AuthLinks, postJson, useSubmit } from "@/app/components/AuthShell";
import { ShopifyLogo, WooCommerceLogo, OwnWebsiteIcon, OtherPlatformIcon } from "@/app/components/PlatformLogos";
import { WEBSITE_PLATFORMS } from "@/lib/platforms";

const PLATFORM_ICON: Record<string, React.ReactNode> = {
  shopify: <ShopifyLogo />,
  woocommerce: <WooCommerceLogo />,
  custom: <OwnWebsiteIcon />,
  other: <OtherPlatformIcon />,
};

// Card picker for the website platform: logo + name, one selected.
function PlatformPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <fieldset style={{ gridColumn: "1 / -1", border: "none", padding: 0, margin: "0 0 14px" }}>
      <legend style={{ fontSize: "12px", fontWeight: 600, color: "var(--ink-2)", marginBottom: "6px", padding: 0 }}>Your website runs on</legend>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: "10px" }}>
        {WEBSITE_PLATFORMS.map((p) => {
          const on = value === p.value;
          return (
            <label
              key={p.value}
              style={{
                position: "relative",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "8px",
                padding: "14px 8px 12px",
                borderRadius: "10px",
                cursor: "pointer",
                border: on ? "2px solid var(--accent)" : "1px solid var(--border-strong)",
                margin: on ? 0 : "1px",
                background: on ? "var(--accent-soft)" : "var(--surface)",
                fontSize: "13px",
                fontWeight: on ? 700 : 500,
                color: "var(--ink)",
                transition: "background 0.15s, border-color 0.15s",
              }}
            >
              <input type="radio" name="platform" value={p.value} checked={on} onChange={() => onChange(p.value)} required style={{ position: "absolute", opacity: 0, pointerEvents: "none" }} />
              {on && (
                <span aria-hidden style={{ position: "absolute", top: "6px", right: "6px", width: "18px", height: "18px", borderRadius: "50%", background: "var(--accent)", color: "white", display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
                </span>
              )}
              {PLATFORM_ICON[p.value]}
              {p.label}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

const BANDS = ["0-300", "300-1,000", "1,000-3,000", "3,000-10,000", "10,000+"];
const COURIERS = [
  { value: "shipmozo", label: "Shipmozo" },
  { value: "shiprocket", label: "Shiprocket" },
  { value: "other", label: "Other / not decided" },
];
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

declare global {
  interface Window {
    turnstile?: { getResponse: () => string | undefined };
  }
}

export default function SignupPage() {
  const [f, setF] = useState({ name: "", brandName: "", email: "", phone: "", platform: "", website: "", ordersBand: BANDS[0], courierProvider: "shipmozo", password: "" });
  const [signupKey] = useState(() => crypto.randomUUID().replace(/-/g, ""));
  const { busy, error, run } = useSubmit();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  useEffect(() => {
    if (!SITE_KEY) return;
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";
    s.async = true;
    document.head.appendChild(s);
  }, []);

  return (
    <AuthShell wide title="Create your store workspace" subtitle="Your dashboard opens in setup mode straight away. Your onboarding manager will finish the setup with you on a call.">
      {error && <AuthNote kind="error">{error}</AuthNote>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const d = await postJson<{ redirect: string }>("/api/auth/signup", { ...f, signupKey, captchaToken: window.turnstile?.getResponse() });
            window.location.href = d.redirect;
          });
        }}
      >
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", columnGap: "14px" }}>
          <AuthField label="Your name" required autoComplete="name" value={f.name} onChange={set("name")} />
          <AuthField label="Brand name" required value={f.brandName} onChange={set("brandName")} />
          <AuthField label="Work email" type="email" required autoComplete="email" value={f.email} onChange={set("email")} />
          <AuthField label="Phone (WhatsApp)" type="tel" required autoComplete="tel" placeholder="98765 43210" value={f.phone} onChange={set("phone")} />
          <PlatformPicker value={f.platform} onChange={(v) => setF({ ...f, platform: v })} />
          <AuthField label="Website domain" required inputMode="url" autoCapitalize="none" placeholder="yourbrand.com" hint="Your store's website on any platform, e.g. yourbrand.com" value={f.website} onChange={set("website")} />
          <AuthSelect label="Orders per month" value={f.ordersBand} onChange={(v) => setF({ ...f, ordersBand: v })} options={BANDS.map((b) => ({ value: b, label: b }))} />
          <AuthSelect label="Courier aggregator" value={f.courierProvider} onChange={(v) => setF({ ...f, courierProvider: v })} options={COURIERS} />
          <AuthField label="Password" type="password" required minLength={10} autoComplete="new-password" value={f.password} onChange={set("password")} hint="At least 10 characters" />
        </div>
        {SITE_KEY && <div className="cf-turnstile" data-sitekey={SITE_KEY} style={{ marginBottom: "14px" }} />}
        <AuthButton type="submit" busy={busy}>{busy ? "Creating your workspace…" : "Create workspace"}</AuthButton>
      </form>
      <AuthLinks links={[{ href: "/login", label: "Already have an account? Log in" }]} />
    </AuthShell>
  );
}
