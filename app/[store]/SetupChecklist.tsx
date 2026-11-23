"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import EmailVerifiedCelebration, { consumeJustVerified } from "./EmailVerifiedCelebration";
import { platformInfo, connectWhat } from "@/lib/platforms";
import { Button, Card, Modal, Note, Pill } from "@/app/components/ui";
import type { OnboardingView } from "@/lib/onboardingView";

// Setup checklist on a signup store's Today page while it isn't LIVE
// (app/[store]/page.tsx). Steps the app can see tick themselves
// (lib/integrations.ts refreshAutoSteps); the rest are ticked by the POC in
// the admin console.
const OWNER_LABEL = { you: "You", call: "On the call", together: "Together" } as const;
const OWNER_TONE = { you: "info", call: "violet", together: "indigo" } as const;
// Replaces the owner pill once a step is done. connect_store's comes from
// the platform (lib/platforms.ts).
const DONE_LABEL: Record<string, string> = {
  verify_email: "Email verified",
  book_call: "Call booked",
  connect_meta: "Meta Ads connected",
  courier_and_warehouses: "Courier set up",
  cod_rules: "COD rules set",
  whatsapp_provider: "WhatsApp and AI caller set up",
  invite_team: "Team invited",
  go_live: "Live",
};
const TICK = (
  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <polyline points="20 6 9 17 4 12" />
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
  const [celebrate, setCelebrate] = useState(false);
  const wasVerified = useRef<boolean | null>(null);

  const load = useCallback(() => {
    fetch("/api/onboarding")
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
        const verified = !!d.onboarding.emailVerified;
        if (verified && (wasVerified.current === false || (wasVerified.current === null && consumeJustVerified(store)))) setCelebrate(true);
        wasVerified.current = verified;
        setView(d.onboarding);
        setIsAdmin(d.role === "admin");
        setShopifyOAuth(!!d.shopifyOAuth);
      })
      .catch((err: Error) => setError(`Could not load your setup checklist: ${err.message}`));
  }, [store]);
  useEffect(load, [load]);

  // Unverified: recheck when the person comes back to this tab (they
  // clicked the link in their mail in another tab), so the step ticks and
  // the balloons show without a reload.
  const unverified = view ? !view.emailVerified : false;
  useEffect(() => {
    if (!unverified) return;
    const onVisible = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [unverified, load]);

  if (error) return <Note kind="err">{error}</Note>;
  if (!view) return null;

  const current = view.steps.find((s) => !s.done && s.key !== "go_live")?.key;
  const platform = platformInfo(view.platform);
  const doneLabel = (key: string) => (key === "connect_store" ? platform.doneLabel : DONE_LABEL[key] ?? "Done");
  const pct = Math.round((view.done / view.total) * 100);

  async function resendMail() {
    setResend("busy");
    const r = await fetch("/api/auth/resend-verification", { method: "POST" });
    const d = await r.json().catch(() => ({}));
    setResend(r.ok ? "sent" : d.error ?? "Could not send the email");
  }

  const action = (key: string) => {
    if (!isAdmin) return null;
    if (key === "verify_email" && !view.emailVerified)
      return <Button size="sm" onClick={resendMail} disabled={resend === "busy" || resend === "sent"}>{resend === "sent" ? "Sent" : "Resend email"}</Button>;
    // The store's own platform; call-connected sites have no button.
    if (key === "connect_store" && (platform.value === "shopify" || platform.value === "woocommerce")) {
      const m = platform.value;
      return <Button size="sm" variant="primary" disabled={!view.emailVerified} title={view.emailVerified ? undefined : "Confirm your email first"} onClick={() => setModal(m)}>{view.connections.store ? "Reconnect" : "Connect"}</Button>;
    }
    if (key === "connect_meta") return <Button size="sm" variant="primary" disabled={!view.emailVerified} title={view.emailVerified ? undefined : "Confirm your email first"} onClick={() => setModal("meta")}>{view.connections.meta ? "Reconnect" : "Connect"}</Button>;
    if (key === "invite_team") return <Link href={`/${store}/system-users`} className="ui-btn ui-btn-secondary sm">Invite</Link>;
    // Shared calendar (lib/onboardingCall.ts); stays after booking to reschedule.
    if (key === "book_call") return <Button size="sm" variant={view.call.at ? "secondary" : "primary"} onClick={() => setModal("call")}>{view.call.at ? "Reschedule" : "Book now"}</Button>;
    return null;
  };

  return (
    <div className="setup-checklist">
      {celebrate && <EmailVerifiedCelebration connectWhat={connectWhat(view.platform)} />}
      {!view.emailVerified && (
        <Note kind="warn">
          Confirm your email ({resend && resend !== "busy" && resend !== "sent" ? resend : "check your inbox"}) to connect {connectWhat(view.platform)}.{" "}
          {isAdmin && <button type="button" className="setup-link" onClick={resendMail} disabled={resend === "busy" || resend === "sent"}>{resend === "sent" ? "Sent again" : "Resend email"}</button>}
        </Note>
      )}
      <div className="setup-grid">
        <Card>
          <div className="setup-welcome">Welcome{view.contactName ? `, ${view.contactName.split(" ")[0]}` : ""}. Let&apos;s get {view.name} live.</div>
          <div className="setup-progress-row">
            <div className="setup-progress" role="progressbar" aria-valuenow={view.done} aria-valuemin={0} aria-valuemax={view.total}>
              <div style={{ width: `${pct}%` }} />
            </div>
            <span className="setup-progress-label">{view.done}/{view.total} done</span>
          </div>
          <ol className="setup-steps">
            {view.steps.map((s, i) => {
              const state = s.done ? "done" : s.key === current ? "current" : "todo";
              return (
                <li key={s.key} className={`setup-step setup-step-${state}`}>
                  <span className="setup-step-mark" aria-hidden>{s.done ? "✓" : i + 1}</span>
                  <span className="setup-step-label">
                    {s.label}
                    {s.key === "book_call" && view.call.at && <span className="setup-step-sub">{fmtCall(view.call.at)}</span>}
                  </span>
                  {s.done
                    ? <Pill tone="success">{TICK}{doneLabel(s.key)}</Pill>
                    : s.key === "book_call" && isAdmin ? null // its "Book now" button says who
                    : <Pill tone={OWNER_TONE[s.owner]}>{OWNER_LABEL[s.owner]}</Pill>}
                  <span className="setup-step-action">{(!s.done || s.key === "book_call") && action(s.key)}</span>
                </li>
              );
            })}
          </ol>
        </Card>

        <Card title="Your onboarding manager">
          {view.poc ? (
            <div className="setup-poc">
              <div className="setup-poc-head">
                {view.poc.photoUrl ? <img src={view.poc.photoUrl} alt="" className="setup-avatar" /> : <span className="setup-avatar">{initials(view.poc.name)}</span>}
                <div>
                  <div className="setup-poc-name">{view.poc.name}</div>
                  <div className="setup-muted">Replies within 4 working hours</div>
                </div>
              </div>
              <div className="setup-call">
                <div className="setup-muted">Onboarding call</div>
                {view.call.at ? <div className="setup-call-at">{fmtCall(view.call.at)}</div> : <div className="setup-call-at setup-muted">Not booked yet</div>}
                <div className="setup-buttons">
                  {view.call.at && view.call.url && <a className="ui-btn ui-btn-primary sm" href={view.call.url} target="_blank" rel="noreferrer">Join</a>}
                  {isAdmin && <Button size="sm" onClick={() => setModal("call")}>{view.call.at ? "Reschedule" : "Book a call"}</Button>}
                </div>
              </div>
              <div className="setup-buttons">
                {view.poc.phone && <a className="ui-btn ui-btn-secondary sm" href={`https://wa.me/${view.poc.phone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer">WhatsApp</a>}
                <a className="ui-btn ui-btn-secondary sm" href={`mailto:${view.poc.email}`}>Email</a>
              </div>
            </div>
          ) : (
            <div className="setup-muted">We&apos;re assigning your onboarding manager. You can already book your onboarding call from the checklist.</div>
          )}
        </Card>
      </div>

      {modal === "shopify" && <ShopifyModal oauth={shopifyOAuth} shopDomain={view.shopifyDomain} onClose={() => setModal(null)} onDone={load} />}
      {modal === "woocommerce" && <WooCommerceModal website={view.website} onClose={() => setModal(null)} onDone={load} />}
      {modal === "meta" && <MetaModal onClose={() => setModal(null)} onDone={load} />}
      {modal === "call" && <CallModal booked={view.call.at} onClose={() => setModal(null)} onDone={load} />}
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
function CallModal({ booked, onClose, onDone }: { booked: string | null; onClose: () => void; onDone: () => void }) {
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
    setDone(`Booked: ${d.when}. We've emailed you the details.`);
    onDone();
  }

  const d = days?.[day];
  const dayLabel = (date: string) => new Date(`${date}T12:00:00+05:30`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  return (
    <Modal
      title={booked ? "Reschedule your onboarding call" : "Book your onboarding call"}
      sub="One hour with your onboarding manager. Monday to Saturday, 9:00 to 18:00 IST."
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
