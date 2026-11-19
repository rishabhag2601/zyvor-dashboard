"use client";
import { useCallback, useEffect, useState } from "react";
import { Card, Note } from "@/app/components/ui";
import type { AdminStoreRow } from "@/lib/platformAdmin";
import AdminShell, { api, fmtDate } from "../AdminShell";
import StoreDrawer, { StatusPill } from "../StoreDrawer";

export default function AllStoresPage() {
  return (
    <AdminShell>
      <AllStores />
    </AdminShell>
  );
}

function AllStores() {
  const [stores, setStores] = useState<AdminStoreRow[] | null>(null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    api<{ stores: AdminStoreRow[] }>("/api/admin/stores").then((d) => setStores(d.stores)).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const needle = q.trim().toLowerCase();
  const shown = (stores ?? []).filter((s) => !needle || [s.id, s.name, s.contactEmail, s.contactName, s.shopifyDomain].some((x) => x?.toLowerCase().includes(needle)));

  return (
    <>
      <div className="admin-title-row">
        <h1 className="admin-title">All stores</h1>
        <input className="admin-input" placeholder="Search name, email, domain" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {error && <Note kind="err">{error}</Note>}
      <Card bodyPadding={false}>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr><th>Store</th><th>Status</th><th>Contact</th><th>Onboarding manager</th><th>Courier</th><th>Signed up</th><th>Live since</th></tr>
            </thead>
            <tbody>
              {stores === null && <tr><td colSpan={7} className="setup-muted">Loading…</td></tr>}
              {shown.map((s) => (
                <tr key={s.id} onClick={() => setOpen(s.id)} className="clickable">
                  <td><b>{s.name}</b>{s.legacy && <span className="setup-muted"> · original</span>}<div className="setup-muted">{s.id}</div></td>
                  <td><StatusPill status={s.status} /></td>
                  <td>{s.contactName ?? "—"}<div className="setup-muted">{s.contactEmail}</div></td>
                  <td>{s.poc?.name ?? <span className="setup-muted">—</span>}</td>
                  <td>{s.courierProvider}</td>
                  <td>{fmtDate(s.createdAt)}</td>
                  <td>{fmtDate(s.liveAt)}</td>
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
