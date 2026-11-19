"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import StatTile from "@/app/components/StatTile";
import { Card, Note } from "@/app/components/ui";
import type { AdminStoreRow, Stage } from "@/lib/platformAdmin";
import AdminShell, { api, fmtDate, useConsoleUser } from "./AdminShell";
import StoreDrawer, { StatusPill } from "./StoreDrawer";

const STAGES: { key: Stage | "all"; label: string }[] = [
  { key: "all", label: "All open" },
  { key: "new", label: "New" },
  { key: "call_booked", label: "Call booked" },
  { key: "in_setup", label: "In setup" },
  { key: "ready", label: "Ready to go live" },
  { key: "paused", label: "Paused" },
];

export default function OnboardingConsolePage() {
  return (
    <AdminShell>
      <Onboarding />
    </AdminShell>
  );
}

function Onboarding() {
  const me = useConsoleUser()!;
  const [stores, setStores] = useState<AdminStoreRow[] | null>(null);
  const [team, setTeam] = useState<{ id: number; name: string; status: string }[]>([]);
  const [stage, setStage] = useState<Stage | "all">("all");
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api<{ stores: AdminStoreRow[] }>("/api/admin/stores").then((d) => setStores(d.stores)).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    // The POC's new-store email links to /admin?store=<id>.
    const linked = new URLSearchParams(window.location.search).get("store");
    if (linked) setOpen(linked);
  }, []);
  useEffect(() => {
    load();
    if (me.role === "platform_admin") api<{ users: { id: number; name: string; status: string }[] }>("/api/admin/team").then((d) => setTeam(d.users.filter((u) => u.status === "active"))).catch((e: Error) => setError(e.message));
  }, [load, me.role]);

  const signup = useMemo(() => (stores ?? []).filter((s) => !s.legacy), [stores]);
  const openStores = signup.filter((s) => s.stage !== "live");
  const shown = openStores.filter((s) => stage === "all" ? s.stage !== "paused" : s.stage === stage);
  const now = Date.now();
  const month = new Date().toISOString().slice(0, 7);

  async function reassign(storeId: string, pocId: string) {
    try {
      await api(`/api/admin/stores/${storeId}`, { method: "PATCH", body: { pocId: pocId === "" ? null : Number(pocId) } });
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <>
      <h1 className="admin-title">Onboarding</h1>
      {error && <Note kind="err">{error}</Note>}
      <div className="admin-kpis">
        <StatTile label="In setup" value={openStores.filter((s) => s.status === "SETUP").length} accent="#c4953f" />
        <StatTile label="Calls in the next 7 days" value={signup.filter((s) => s.callAt && new Date(s.callAt).getTime() > now && new Date(s.callAt).getTime() < now + 7 * 86400_000).length} accent="#2a78d6" />
        <StatTile label="Ready to go live" value={signup.filter((s) => s.stage === "ready").length} accent="#0f9960" />
        <StatTile label="Went live this month" value={signup.filter((s) => s.liveAt?.startsWith(month)).length} accent="#15171b" />
      </div>

      <div className="admin-chips" role="tablist">
        {STAGES.map((st) => {
          const n = st.key === "all" ? openStores.filter((s) => s.stage !== "paused").length : openStores.filter((s) => s.stage === st.key).length;
          return (
            <button key={st.key} type="button" role="tab" aria-selected={stage === st.key} className={stage === st.key ? "active" : undefined} onClick={() => setStage(st.key)}>
              {st.label} <span>{n}</span>
            </button>
          );
        })}
      </div>

      <Card bodyPadding={false}>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr><th>Store</th><th>Contact</th><th>Onboarding manager</th><th>Call</th><th>Progress</th><th>Status</th><th>Signed up</th></tr>
            </thead>
            <tbody>
              {stores === null && <tr><td colSpan={7} className="setup-muted">Loading…</td></tr>}
              {stores && shown.length === 0 && <tr><td colSpan={7} className="setup-muted">No stores here</td></tr>}
              {shown.map((s) => (
                <tr key={s.id} onClick={() => setOpen(s.id)} className="clickable">
                  <td><b>{s.name}</b><div className="setup-muted">{s.shopifyDomain ?? s.id}</div></td>
                  <td>{s.contactName ?? "—"}<div className="setup-muted">{s.contactEmail}{!s.emailVerified && " · unconfirmed"}</div></td>
                  <td onClick={(e) => e.stopPropagation()}>
                    {me.role === "platform_admin" ? (
                      <select className="admin-input sm" value={s.poc?.id ?? ""} onChange={(e) => reassign(s.id, e.target.value)}>
                        <option value="">Unassigned</option>
                        {team.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                        {s.poc && !team.some((u) => u.id === s.poc!.id) && <option value={s.poc.id}>{s.poc.name} (inactive)</option>}
                      </select>
                    ) : (s.poc?.name ?? "Unassigned")}
                  </td>
                  <td>{s.callAt ? fmtDate(s.callAt, true) : <span className="setup-muted">Not booked</span>}</td>
                  <td>
                    <div className="admin-progress"><div style={{ width: `${(s.done / s.total) * 100}%` }} /></div>
                    <div className="setup-muted">{s.done}/{s.total}{s.leftForLive ? ` · ${s.leftForLive} left for live` : " · ready"}</div>
                  </td>
                  <td><StatusPill status={s.status} /></td>
                  <td>{fmtDate(s.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {open && <StoreDrawer storeId={open} onClose={() => setOpen(null)} onChanged={load} />}
    </>
  );
}
