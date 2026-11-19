"use client";
import { useEffect, useState } from "react";
import { AuthShell, AuthField, AuthSelect, AuthButton, AuthNote, AuthLinks, postJson, useSubmit } from "@/app/components/AuthShell";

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
  const [f, setF] = useState({ name: "", brandName: "", email: "", phone: "", shopifyDomain: "", ordersBand: BANDS[0], courierProvider: "shipmozo", password: "" });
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
          <AuthField label="Shopify store domain" required placeholder="your-store.myshopify.com" hint="Your .myshopify.com address, or paste your Shopify admin URL. Not your custom domain." value={f.shopifyDomain} onChange={set("shopifyDomain")} />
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
