"use client";
import { useCallback, useEffect, useState } from "react";
import { Button, Note, Pill } from "@/app/components/ui";
import type { OnboardingView } from "@/lib/onboardingView";
import { api, fmtDate, useConsoleUser } from "./AdminShell";
import { WEBSITE_PLATFORMS, platformInfo } from "@/lib/platforms";

// Side panel for one store: checklist (the POC ticks the call steps),
// courier keys, internal notes, Go live / Pause / Resume, audit log.
interface Detail {
  store: {
    id: string; name: string; status: string; legacy: boolean; contactName: string | null; contactEmail: string | null; contactPhone: string | null;
    shopifyDomain: string | null; ordersPerMonthBand: string | null; courierProvider: string; internalNotes: string | null; pocId: number | null;
    createdAt: string; liveAt: string | null; onboardingCallAt: string | null; onboardingCallUrl: string | null;
  };
  onboarding: OnboardingView | null;
  audit: { at: string; actor: string; action: string; detail: string | null }[];
}

const OWNER_LABEL = { you: "Client", call: "On the call", together: "Together" } as const;

export default function StoreDrawer({ storeId, onClose, onChanged }: { storeId: string; onClose: () => void; onChanged: () => void }) {
  const me = useConsoleUser();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState("");
  const [courier, setCourier] = useState({ publicKey: "", privateKey: "" });

  const load = useCallback(() => {
    api<Detail>(`/api/admin/stores/${storeId}`)
      .then((x) => { setD(x); setNotes(x.store.internalNotes ?? ""); })
      .catch((e: Error) => setError(e.message));
  }, [storeId]);
  useEffect(load, [load]);

  async function act(fn: () => Promise<unknown>, ok?: string) {
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const r = (await fn()) as { mail?: string } | undefined;
      setMsg(r?.mail ?? ok ?? "");
      load();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }

  const patch = (body: unknown, ok?: string) => act(() => api(`/api/admin/stores/${storeId}`, { method: "PATCH", body }), ok);
  const status = (action: string, ok: string) => act(() => api(`/api/admin/stores/${storeId}/status`, { body: { action } }), ok);

  const s = d?.store;
  const v = d?.onboarding;
  const left = v?.leftForLive.length ?? 0;

  return (
    <div className="ui-overlay admin-drawer-overlay" onClick={onClose}>
      <aside className="admin-drawer" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="admin-drawer-head">
          <div>
            <div className="ui-modal-title">{s?.name ?? storeId}</div>
            <div className="ui-modal-sub">{storeId}{s?.shopifyDomain ? ` · ${s.shopifyDomain}` : ""}</div>
          </div>
          <button type="button" className="ui-modal-x" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="admin-drawer-body">
          {error && <Note kind="err">{error}</Note>}
          {msg && <Note kind="ok">{msg}</Note>}
          {!d ? !error && <div className="setup-muted">Loading…</div> : (
            <>
              <section className="admin-section">
                <dl className="admin-facts">
                  <dt>Status</dt><dd><StatusPill status={s!.status} /></dd>
                  <dt>Contact</dt><dd>{s!.contactName ?? "—"}{s!.contactEmail && <> · <a href={`mailto:${s!.contactEmail}`}>{s!.contactEmail}</a></>}{s!.contactPhone && <> · <a href={`https://wa.me/${s!.contactPhone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer">{s!.contactPhone}</a></>}</dd>
                  <dt>Orders / month</dt><dd>{s!.ordersPerMonthBand ?? "—"}</dd>
                  <dt>Signed up</dt><dd>{fmtDate(s!.createdAt)}{v && !v.emailVerified && " · email not confirmed"}</dd>
                  <dt>Call</dt><dd>{s!.onboardingCallAt ? fmtDate(s!.onboardingCallAt, true) : "Not booked"}{s!.onboardingCallUrl && <> · <a href={s!.onboardingCallUrl} target="_blank" rel="noreferrer">Join</a></>}</dd>
                  {s!.liveAt && <><dt>Live since</dt><dd>{fmtDate(s!.liveAt)}</dd></>}
                </dl>
              </section>

              {s!.legacy ? (
                <Note kind="info">An original store. It is always live and has no onboarding checklist; Pause is not offered.</Note>
              ) : (
                <>
                  <section className="admin-section">
                    <h3>Checklist · {v!.done}/{v!.total}</h3>
                    <ul className="admin-checklist">
                      {v!.steps.filter((x) => x.key !== "go_live").map((x) => (
                        <li key={x.key}>
                          <label>
                            <input type="checkbox" checked={x.done} disabled={busy} onChange={(e) => patch({ step: { key: x.key, done: e.target.checked } })} />
                            <span>{x.label}</span>
                          </label>
                          <Pill tone={x.owner === "call" ? "violet" : x.owner === "you" ? "info" : "indigo"}>{OWNER_LABEL[x.owner]}</Pill>
                          <span className="setup-muted">{x.done ? `${x.doneBy === "auto" ? "auto" : x.doneBy?.replace(/^(platform|client):/, "")} · ${fmtDate(x.doneAt)}` : ""}</span>
                        </li>
                      ))}
                    </ul>
                    <div className="admin-row" style={{ alignItems: "center", gap: 8 }}>
                      <span className="setup-muted">Website platform</span>
                      <select className="admin-input" style={{ maxWidth: 200 }} value={v!.platform} disabled={busy} onChange={(e) => patch({ platform: e.target.value }, "Platform changed")}>
                        {WEBSITE_PLATFORMS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                      </select>
                    </div>
                    <div className="setup-muted">Connected: {platformInfo(v!.platform).connect === "self" ? `${platformInfo(v!.platform).label} ${v!.connections.store ? "yes" : "no"}` : `${platformInfo(v!.platform).label}: set up on the call, tick "${platformInfo(v!.platform).stepLabel}" when done`} · Meta Ads {v!.connections.meta ? "yes" : "no"} · Courier {v!.connections.courier ? "yes" : "no"}</div>
                  </section>

                  <section className="admin-section">
                    <h3>Courier ({s!.courierProvider})</h3>
                    {v!.connections.courier && <div className="setup-muted" style={{ marginBottom: 8 }}>Keys saved (encrypted). Enter both again to replace them.</div>}
                    <div className="admin-row">
                      <input className="admin-input" placeholder="Public key" autoComplete="off" value={courier.publicKey} onChange={(e) => setCourier({ ...courier, publicKey: e.target.value })} />
                      <input className="admin-input" placeholder="Private key" type="password" autoComplete="off" value={courier.privateKey} onChange={(e) => setCourier({ ...courier, privateKey: e.target.value })} />
                      <Button size="sm" disabled={busy || !courier.publicKey || !courier.privateKey} onClick={() => patch({ courier: { provider: "shipmozo", ...courier } }, "Courier keys saved").then(() => setCourier({ publicKey: "", privateKey: "" }))}>Save keys</Button>
                    </div>
                  </section>
                </>
              )}

              <section className="admin-section">
                <h3>Internal notes</h3>
                <textarea className="admin-input" rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Only the platform team sees these" />
                <Button size="sm" disabled={busy || notes === (s!.internalNotes ?? "")} onClick={() => patch({ internalNotes: notes }, "Notes saved")}>Save notes</Button>
              </section>

              {!s!.legacy && (
                <section className="admin-section admin-actions">
                  {s!.status === "SETUP" && (
                    <Button
                      variant="primary"
                      disabled={busy || left > 0}
                      title={left > 0 ? `Still open: ${v!.leftForLive.join(", ")}` : undefined}
                      onClick={() => {
                        if (!window.confirm(`Go live with ${s!.name}? Calls, WhatsApp, courier bookings and automations switch on for this store, and the client gets an email.`)) return;
                        status("go_live", `${s!.name} is live`);
                      }}
                    >
                      {left > 0 ? `Go live (${left} step${left === 1 ? "" : "s"} left)` : "Go live"}
                    </Button>
                  )}
                  {(s!.status === "LIVE" || s!.status === "SETUP") && (
                    <Button
                      disabled={busy}
                      onClick={() => {
                        if (!window.confirm(`Pause ${s!.name}? Calls, WhatsApp, courier bookings and automations stop until it is resumed.`)) return;
                        status("pause", "Paused");
                      }}
                    >
                      Pause
                    </Button>
                  )}
                  {s!.status === "PAUSED" && <Button disabled={busy} onClick={() => status("resume", "Resumed")}>Resume</Button>}
                </section>
              )}

              <section className="admin-section">
                <h3>Activity</h3>
                <ul className="admin-audit">
                  {d.audit.length === 0 && <li className="setup-muted">Nothing yet</li>}
                  {d.audit.map((a, i) => (
                    <li key={i}><span className="setup-muted">{fmtDate(a.at, true)}</span> {a.action} <span className="setup-muted">by {a.actor}</span></li>
                  ))}
                </ul>
              </section>
              {me?.role !== "platform_admin" && <div className="setup-muted">Reassigning the onboarding manager is for platform admins.</div>}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}

export function StatusPill({ status }: { status: string }) {
  const tone = status === "LIVE" ? "success" : status === "PAUSED" ? "danger" : status === "SETUP" ? "warning" : "neutral";
  return <Pill tone={tone}>{status}</Pill>;
}
