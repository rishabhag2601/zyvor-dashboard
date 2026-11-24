"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import EmailVerifiedCelebration, { consumeJustVerified, JUST_VERIFIED_KEY } from "./EmailVerifiedCelebration";
import StepCelebration, { unseenDoneSteps } from "./StepCelebration";
import { platformInfo, connectWhat } from "@/lib/platforms";
import { Button, Modal, Note } from "@/app/components/ui";
import type { OnboardingView } from "@/lib/onboardingView";

// Setup checklist on a signup store's Today page while it isn't LIVE
// (app/[store]/page.tsx). Steps the app can see tick themselves
// (lib/integrations.ts refreshAutoSteps); the rest are ticked by the POC in
// the admin console.
//
// Layout (redesign 2026-11-23): "Your steps", "With your onboarding
// buddy", then Go live. Every row is mark | title + hint | a fixed-width
// right column holding one thing: a button (dark only for the next step), a
// green "done" chip, or a grey chip for steps done on the call.

// Shown once a step is done. connect_store's comes from the platform
// (lib/platforms.ts).
const DONE_LABEL: Record<string, string> = {
  verify_email: "Email verified",
  book_call: "Call booked",
  connect_meta: "Meta Ads connected",
  courier_and_warehouses: "Courier set up",
  cod_rules: "COD rules set",
  whatsapp_provider: "WhatsApp set up",
  invite_team: "Team invited",
  go_live: "Live",
};

const HINT: Record<string, string> = {
  verify_email: "Click the link in the email we sent you",
  connect_meta: "Ad spend and ROAS next to your real profit",
  courier_and_warehouses: "Courier account and pickup warehouses",
  cod_rules: "When to confirm, call or cancel COD orders",
  whatsapp_provider: "Message templates, calling hours and AI caller",
  invite_team: "Add teammates and choose what they can see",
  go_live: "Your buddy switches it on once every step above is done",
};

const CHECK = (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <polyline points="20 6 9 17 4 12" />
  </svg>
);
const PHONE = (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" />
  </svg>
);
const CHAT = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
  </svg>
);
const MAIL = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="2" y="4" width="20" height="16" rx="2" />
    <path d="m22 7-10 6L2 7" />
  </svg>
);
const CALENDAR = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="3" y="4" width="18" height="18" rx="2" />
    <path d="M16 2v4M8 2v4M3 10h18" />
  </svg>
);

function fmtCall(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }) + " IST";
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
}

export default function SetupChecklist({ store }: { store: string }) {
  const [view, setView] = useState<OnboardingView | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [shopifyOAuth, setShopifyOAuth] = useState(false);
  const [error, setError] = useState("");
  const [modal, setModal] = useState<"shopify" | "woocommerce" | "meta" | "call" | null>(null);
  const [resend, setResend] = useState<"" | "busy" | "sent" | string>("");
  const [emailNote, setEmailNote] = useState(false);
  // The step being celebrated (StepCelebration), or null.
  const [celebration, setCelebration] = useState<string | null>(null);
  // Short confirmation after a reschedule (moving the call is not a new
  // step, so it gets no celebration).
  const [toast, setToast] = useState("");
  const prevDone = useRef<string[] | null>(null);

  const load = useCallback(() => {
    fetch("/api/onboarding")
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
        // Celebrate a step that turned done: since the last load, or since
        // the client last saw the checklist in this browser.
        const ov = d.onboarding as OnboardingView;
        const doneKeys = ov.steps.filter((s) => s.done).map((s) => s.key);
        const prev = prevDone.current;
        prevDone.current = doneKeys;
        const fresh = new Set(unseenDoneSteps(store, doneKeys));
        if (prev) for (const k of doneKeys) if (!prev.includes(k)) fresh.add(k);
        if (prev === null && consumeJustVerified(store) && ov.emailVerified) fresh.add("verify_email");
        if (fresh.has("verify_email")) setEmailNote(true);
        if (fresh.size) setCelebration(fresh.has("go_live") ? "go_live" : [...doneKeys].reverse().find((k) => fresh.has(k))!);
        setView(d.onboarding);
        setIsAdmin(d.role === "admin");
        setShopifyOAuth(!!d.shopifyOAuth);
      })
      .catch((err: Error) => setError(`Could not load your setup checklist: ${err.message}`));
  }, [store]);
  useEffect(load, [load]);

  // Recheck when the client comes back to this tab, so a step ticked by the
  // buddy shows (and is celebrated) without a reload. While the email is
  // unverified also poll every 4s and listen for the /verify-email page's
  // flag (storage event): the link may be opened in another tab, a window
  // beside this one, or on another device.
  const unverified = view ? !view.emailVerified : false;
  const live = !!view?.steps.find((s) => s.key === "go_live")?.done;
  useEffect(() => {
    if (live) return;
    const onVisible = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [live, load]);
  useEffect(() => {
    if (!unverified) return;
    const poll = setInterval(() => { if (document.visibilityState === "visible") load(); }, 4000);
    const onStorage = (e: StorageEvent) => { if (e.key === JUST_VERIFIED_KEY(store) && e.newValue === "1") load(); };
    window.addEventListener("storage", onStorage);
    return () => {
      clearInterval(poll);
      window.removeEventListener("storage", onStorage);
    };
  }, [unverified, load, store]);
  const closeCelebration = useCallback(() => setCelebration(null), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  if (error) return <Note kind="err">{error}</Note>;
  if (!view) return null;

  const platform = platformInfo(view.platform);
  const doneLabel = (key: string) => (key === "connect_store" ? platform.doneLabel : DONE_LABEL[key] ?? "Done");
  const pct = Math.round((view.done / view.total) * 100);

  async function resendMail() {
    setResend("busy");
    const r = await fetch("/api/auth/resend-verification", { method: "POST" });
    const d = await r.json().catch(() => ({}));
    setResend(r.ok ? "sent" : d.error ?? "Could not send the email");
  }

  const hint = (key: string): string => {
    if (key === "connect_store") return platform.connect === "self" ? `Import your ${platform.label} orders and revenue` : "Your buddy connects it with you on the call";
    if (key === "book_call") return view.call.at ? fmtCall(view.call.at) : "One hour with your onboarding buddy";
    return HINT[key] ?? "";
  };

  // The client's button for a step, or null. `primary` marks the next step.
  const button = (key: string, primary: boolean): React.ReactNode => {
    if (!isAdmin) return null;
    const v = primary ? "primary" : "secondary";
    const needsEmail = !view.emailVerified ? "Confirm your email first" : undefined;
    if (key === "verify_email" && !view.emailVerified)
      return <Button size="sm" variant={v} className="setup-btn" onClick={resendMail} disabled={resend === "busy" || resend === "sent"}>{resend === "sent" ? "Email sent" : "Resend email"}</Button>;
    if (key === "connect_store" && (platform.value === "shopify" || platform.value === "woocommerce")) {
      const m = platform.value;
      return <Button size="sm" variant={v} className="setup-btn" disabled={!!needsEmail} title={needsEmail} onClick={() => setModal(m)}>{view.connections.store ? "Reconnect" : "Connect"}</Button>;
    }
    if (key === "connect_meta") return <Button size="sm" variant={v} className="setup-btn" disabled={!!needsEmail} title={needsEmail} onClick={() => setModal("meta")}>{view.connections.meta ? "Reconnect" : "Connect"}</Button>;
    if (key === "book_call") return <Button size="sm" variant={view.call.at ? "secondary" : v} className="setup-btn" onClick={() => setModal("call")}>{view.call.at ? "Reschedule" : "Book now"}</Button>;
    if (key === "invite_team") return <Link href={`/${store}/system-users`} className={`ui-btn ui-btn-${v} sm setup-btn`}>Invite</Link>;
    return null;
  };

  // Steps the client acts on vs. the ones done with the manager. A
  // call-connected website moves to the manager's list.
  const steps = view.steps.filter((s) => s.key !== "go_live");
  const mine = steps.filter((s) => s.owner === "you");
  const withManager = steps.filter((s) => s.owner !== "you");
  const goLive = view.steps.find((s) => s.key === "go_live");
  const next = steps.find((s) => !s.done && button(s.key, false))?.key;

  const row = (s: OnboardingView["steps"][number], n: number) => {
    const isNext = s.key === next;
    const btn = button(s.key, isNext);
    const right = s.key === "book_call" && s.done && btn
      ? btn
      : s.done
        ? <span className="setup-chip setup-chip-done">{CHECK}{doneLabel(s.key)}</span>
        : btn ?? (s.owner === "you" ? null : <span className="setup-chip">{PHONE}{s.owner === "together" ? "Together" : "On the call"}</span>);
    return (
      <li key={s.key} className={`setup-row${s.done ? " is-done" : ""}${isNext ? " is-next" : ""}`}>
        <span className="setup-mark" aria-hidden>{s.done ? CHECK : n}</span>
        <span className="setup-text">
          <span className="setup-title">{s.label}</span>
          <span className="setup-hint">{s.key === "book_call" && view.call.at ? <>{CALENDAR}{hint(s.key)}</> : hint(s.key)}</span>
        </span>
        <span className="setup-right">
          {s.key === "book_call" && s.done && <span className="setup-chip setup-chip-done setup-chip-inline">{CHECK}{doneLabel(s.key)}</span>}
          {right}
        </span>
      </li>
    );
  };

  return (
    <div className="setup-checklist">
      {emailNote && <EmailVerifiedCelebration connectWhat={connectWhat(view.platform)} />}
      {toast && <div className="setup-toast" role="status">{CALENDAR}{toast}</div>}
      {celebration && <StepCelebration stepLabel={doneLabel(celebration)} live={celebration === "go_live"} onClose={closeCelebration} />}
      {!view.emailVerified && (
        <Note kind="warn">
          Confirm your email ({resend && resend !== "busy" && resend !== "sent" ? resend : "check your inbox"}) to connect {connectWhat(view.platform)}.{" "}
          {isAdmin && <button type="button" className="setup-link" onClick={resendMail} disabled={resend === "busy" || resend === "sent"}>{resend === "sent" ? "Sent again" : "Resend email"}</button>}
        </Note>
      )}
      <div className="setup-grid">
        <section className="setup-card">
          <header className="setup-head">
            <div>
              <div className="setup-eyebrow">Store setup</div>
              <h2 className="setup-welcome">Welcome{view.contactName ? `, ${view.contactName.split(" ")[0]}` : ""}. Let&apos;s get {view.name} live.</h2>
            </div>
            <div className="setup-count"><b>{view.done}</b><span>/{view.total}</span><small>steps done</small></div>
          </header>
          <div className="setup-progress" role="progressbar" aria-valuenow={view.done} aria-valuemin={0} aria-valuemax={view.total} aria-label="Setup progress">
            <div style={{ width: `${pct}%` }} />
          </div>

          <div className="setup-section-label">Your steps</div>
          <ol className="setup-list">{mine.map((s) => row(s, steps.indexOf(s) + 1))}</ol>

          <div className="setup-section-label">With your onboarding buddy</div>
          <ol className="setup-list">{withManager.map((s) => row(s, steps.indexOf(s) + 1))}</ol>

          {goLive && (
            <div className={`setup-golive${goLive.done ? " is-done" : ""}`}>
              <span className="setup-golive-icon" aria-hidden>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z" /><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z" /><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" /></svg>
              </span>
              <span className="setup-text">
                <span className="setup-title">{goLive.done ? "Your store is live" : "Go live"}</span>
                <span className="setup-hint">{goLive.done ? "Calls, WhatsApp and automations are on" : HINT.go_live}</span>
              </span>
              <span className="setup-right"><span className={`setup-chip${goLive.done ? " setup-chip-done" : ""}`}>{goLive.done ? <>{CHECK}Live</> : `${view.total - view.done} to go`}</span></span>
            </div>
          )}
        </section>

        <aside className="setup-card setup-poc">
          <div className="setup-eyebrow">Your onboarding buddy</div>
          {view.poc ? (
            <>
              <div className="setup-poc-head">
                {view.poc.photoUrl ? <img src={view.poc.photoUrl} alt="" className="setup-avatar" /> : <span className="setup-avatar">{initials(view.poc.name)}</span>}
                <div>
                  <div className="setup-poc-name">{view.poc.name} <span className="setup-poc-tag">(Your Buddy)</span></div>
                  <div className="setup-hint">Replies within 4 working hours</div>
                </div>
              </div>
              <div className="setup-call">
                <div className="setup-hint">Onboarding call</div>
                <div className="setup-call-at">{view.call.at ? <>{CALENDAR}{fmtCall(view.call.at)}</> : "Not booked yet"}</div>
                {view.call.at && view.call.url && <a className="ui-btn ui-btn-primary sm setup-btn-full" href={view.call.url} target="_blank" rel="noreferrer">Join call</a>}
                {isAdmin && <Button size="sm" variant={view.call.at ? "secondary" : "primary"} className="setup-btn-full" onClick={() => setModal("call")}>{view.call.at ? "Reschedule" : "Book a call"}</Button>}
              </div>
              <div className={`setup-contact${view.poc.phone ? "" : " single"}`}>
                {view.poc.phone && <a className="ui-btn ui-btn-secondary sm" href={`https://wa.me/${view.poc.phone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer">{CHAT}WhatsApp</a>}
                <a className="ui-btn ui-btn-secondary sm" href={`mailto:${view.poc.email}`}>{MAIL}Email</a>
              </div>
            </>
          ) : (
            <div className="setup-hint">We&apos;re assigning your onboarding buddy. You can already book your onboarding call from the checklist.</div>
          )}
        </aside>
      </div>

      {modal === "shopify" && <ShopifyModal oauth={shopifyOAuth} shopDomain={view.shopifyDomain} onClose={() => setModal(null)} onDone={load} />}
      {modal === "woocommerce" && <WooCommerceModal website={view.website} onClose={() => setModal(null)} onDone={load} />}
      {modal === "meta" && <MetaModal onClose={() => setModal(null)} onDone={load} />}
      {modal === "call" && <CallModal booked={view.call.at} onClose={() => setModal(null)} onDone={load} onMoved={(when) => { setModal(null); setToast(`Call moved to ${when}`); }} />}
    </div>
  );
}

function useConnect(url: string, onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  async function submit(body: unknown, ok: (d: Record<string, unknown>) => string) {
    setBusy(true);
    setError("");
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setResult(ok(d));
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  }
  return { busy, error, result, submit };
}

function ShopifyModal({ oauth, shopDomain, onClose, onDone }: { oauth: boolean; shopDomain: string | null; onClose: () => void; onDone: () => void }) {
  const [shop, setShop] = useState(shopDomain ?? "");
  const [token, setToken] = useState("");
  const c = useConnect("/api/onboarding/shopify", onDone);
  return (
    <Modal
      title="Connect Shopify"
      sub="Shopify admin → Settings → Apps and sales channels → Develop apps → create an app with read access to orders, customers, products and analytics → install it and copy the Admin API access token."
      onClose={onClose}
      footer={c.result ? <Button onClick={onClose}>Close</Button> : <Button variant="primary" disabled={c.busy || !token || !shop.trim()} onClick={() => c.submit({ token, shopDomain: shop }, (d) => `Connected to ${d.shop}. ${d.imported == null ? "The order import failed; it will retry on the next sync." : `${d.imported} orders from the last 90 days imported.`}`)}>{c.busy ? "Checking…" : "Connect"}</Button>}
    >
      {c.error && <Note kind="err">{c.error}</Note>}
      {c.result ? <Note kind="ok">{c.result}</Note> : (
        <>
          <label className="setup-field">
            <span>Shopify address</span>
            <input autoComplete="off" autoCapitalize="none" placeholder="your-store.myshopify.com" value={shop} onChange={(e) => setShop(e.target.value)} />
            <span className="setup-muted" style={{ fontWeight: 400 }}>Your .myshopify.com address (Shopify admin → Settings → Domains), or paste your Shopify admin URL.</span>
          </label>
          {oauth && (
            <div style={{ marginBottom: 14 }}>
              {/* An API route that redirects to Shopify, not a page: a full navigation is intended. */}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a className="ui-btn ui-btn-primary" aria-disabled={!shop.trim()} style={shop.trim() ? undefined : { pointerEvents: "none", opacity: 0.5 }} href={`/api/onboarding/shopify/install?${new URLSearchParams({ shop: shop.trim() })}`}>Connect with Shopify</a>
              <div className="setup-muted" style={{ marginTop: 8 }}>Or paste a token from a custom app:</div>
            </div>
          )}
          <label className="setup-field">
            <span>Admin API access token</span>
            <input type="password" autoComplete="off" placeholder="shpat_…" value={token} onChange={(e) => setToken(e.target.value)} />
          </label>
          <Note kind="info">Not sure how to create the access token? Your onboarding buddy will help you integrate Shopify on your onboarding call.</Note>
        </>
      )}
    </Modal>
  );
}

interface CallDay { date: string; slots: { start: string; available: boolean; mine: boolean }[] }

const hm = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
const hmEnd = (iso: string) => hm(new Date(Date.parse(iso) + 3600_000).toISOString());

// Onboarding call calendar: one shared calendar for all clients, Monday to
// Saturday 9:00-18:00 IST, one-hour calls. Taken hours show as Booked.
function CallModal({ booked, onClose, onDone, onMoved }: { booked: string | null; onClose: () => void; onDone: () => void; onMoved: (when: string) => void }) {
  const [days, setDays] = useState<CallDay[] | null>(null);
  const [day, setDay] = useState(0);
  const [pick, setPick] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  const loadSlots = useCallback(() => {
    fetch("/api/onboarding/call")
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
        setDays(d.days);
        const first = (d.days as CallDay[]).findIndex((x) => x.slots.some((s) => s.available || s.mine));
        setDay((cur) => (cur === 0 && first > 0 ? first : cur));
      })
      .catch((err: Error) => setError(`Could not load the calendar: ${err.message}`));
  }, []);
  useEffect(loadSlots, [loadSlots]);

  async function book() {
    if (!pick) return;
    setBusy(true);
    setError("");
    const r = await fetch("/api/onboarding/call", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ start: pick }) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) {
      setError(d.error ?? `HTTP ${r.status}`);
      setPick(null);
      loadSlots();
      return;
    }
    onDone();
    if (booked) return onMoved(d.when);
    setDone(`Booked: ${d.when}. We've emailed you the details.`);
  }

  const d = days?.[day];
  const dayLabel = (date: string) => new Date(`${date}T12:00:00+05:30`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  return (
    <Modal
      title={booked ? "Reschedule your onboarding call" : "Book your onboarding call"}
      sub="One hour with your onboarding buddy. Monday to Saturday, 9:00 to 18:00 IST."
      onClose={onClose}
      width={620}
      footer={done ? <Button onClick={onClose}>Close</Button> : <Button variant="primary" disabled={!pick || busy} onClick={book}>{busy ? "Booking…" : pick ? `Book ${dayLabel(d!.date)}, ${hm(pick)}-${hmEnd(pick)}` : "Pick a time"}</Button>}
    >
      {error && <Note kind="err">{error}</Note>}
      {done ? <Note kind="ok">{done}</Note> : !days ? <div className="setup-muted">Loading the calendar…</div> : (
        <>
          {booked && <div className="setup-muted" style={{ marginBottom: 10 }}>Now booked: {fmtCall(booked)}. Pick a new time to move it.</div>}
          <div className="call-days" role="tablist">
            {days.map((x, i) => {
              const free = x.slots.filter((s) => s.available).length;
              return (
                <button key={x.date} type="button" role="tab" aria-selected={i === day} className={`call-day${i === day ? " on" : ""}`} onClick={() => { setDay(i); setPick(null); }}>
                  <span>{dayLabel(x.date)}</span>
                  <small>{free ? `${free} free` : "Full"}</small>
                </button>
              );
            })}
          </div>
          {d && (
            <div className="call-slots">
              {d.slots.map((s) => (
                <button
                  key={s.start}
                  type="button"
                  disabled={!s.available}
                  className={`call-slot${pick === s.start ? " on" : ""}${s.mine ? " mine" : ""}`}
                  onClick={() => setPick(s.start)}
                >
                  {hm(s.start)}-{hmEnd(s.start)}
                  {!s.available && <small>{s.mine ? "Your call" : "Booked"}</small>}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

function WooCommerceModal({ website, onClose, onDone }: { website: string | null; onClose: () => void; onDone: () => void }) {
  const [site, setSite] = useState(website ?? "");
  const [key, setKey] = useState("");
  const [secret, setSecret] = useState("");
  const c = useConnect("/api/onboarding/woocommerce", onDone);
  return (
    <Modal
      title="Connect WooCommerce"
      sub="WordPress admin → WooCommerce → Settings → Advanced → REST API → Add key → Permissions: Read → Generate API key. Copy the consumer key and consumer secret."
      onClose={onClose}
      footer={c.result ? <Button onClick={onClose}>Close</Button> : <Button variant="primary" disabled={c.busy || !site.trim() || !key || !secret} onClick={() => c.submit({ site, consumerKey: key, consumerSecret: secret }, (d) => `Connected to ${d.site}. ${d.imported == null ? "The order import failed; it will retry on the next sync." : `${d.imported} orders from the last 90 days imported.`}`)}>{c.busy ? "Checking…" : "Connect"}</Button>}
    >
      {c.error && <Note kind="err">{c.error}</Note>}
      {c.result ? <Note kind="ok">{c.result}</Note> : (
        <>
          <label className="setup-field">
            <span>Website address</span>
            <input autoComplete="off" autoCapitalize="none" placeholder="yourbrand.com" value={site} onChange={(e) => setSite(e.target.value)} />
          </label>
          <label className="setup-field">
            <span>Consumer key</span>
            <input autoComplete="off" placeholder="ck_…" value={key} onChange={(e) => setKey(e.target.value)} />
          </label>
          <label className="setup-field">
            <span>Consumer secret</span>
            <input type="password" autoComplete="off" placeholder="cs_…" value={secret} onChange={(e) => setSecret(e.target.value)} />
          </label>
        </>
      )}
    </Modal>
  );
}

function MetaModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [token, setToken] = useState("");
  const [account, setAccount] = useState("");
  const c = useConnect("/api/onboarding/meta", onDone);
  return (
    <Modal
      title="Connect Meta Ads"
      sub="A system user access token with ads_read (Business settings → Users → System users → Generate token), and your ad account ID (the number after act_ in Ads Manager)."
      onClose={onClose}
      footer={c.result ? <Button onClick={onClose}>Close</Button> : <Button variant="primary" disabled={c.busy || !token || !account} onClick={() => c.submit({ token, adAccountId: account }, (d) => `Connected to ${d.account}. ${d.days == null ? "The spend import failed; it will retry on the next sync." : `${d.days} days of spend imported.`}`)}>{c.busy ? "Checking…" : "Connect"}</Button>}
    >
      {c.error && <Note kind="err">{c.error}</Note>}
      {c.result ? <Note kind="ok">{c.result}</Note> : (
        <>
          <Note kind="info" style={{ marginBottom: 12 }}>Not sure where to find these? Your onboarding buddy will help you set this up on your onboarding call.</Note>
          <label className="setup-field">
            <span>Access token</span>
            <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
          </label>
          <label className="setup-field">
            <span>Ad account ID</span>
            <input inputMode="numeric" placeholder="1234567890" value={account} onChange={(e) => setAccount(e.target.value)} />
          </label>
        </>
      )}
    </Modal>
  );
}
