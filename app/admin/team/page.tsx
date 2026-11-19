"use client";
import { useCallback, useEffect, useState } from "react";
import { Button, Card, Note, Pill } from "@/app/components/ui";
import AdminShell, { api, fmtDate, useConsoleUser } from "../AdminShell";

interface Member {
  id: number; email: string; name: string; role: string; status: string; phone: string | null; photoUrl: string | null; bookingUrl: string | null;
  hasPassword: boolean; openStores: number; lastAssignedAt: string | null;
}

export default function TeamPage() {
  return (
    <AdminShell>
      <Team />
    </AdminShell>
  );
}

const EMPTY = { name: "", email: "", role: "poc", phone: "", bookingUrl: "", photoUrl: "" };

function Team() {
  const me = useConsoleUser()!;
  const [data, setData] = useState<{ assignment: string; users: Member[] } | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [edit, setEdit] = useState<Member | null>(null);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const load = useCallback(() => {
    api<{ assignment: string; users: Member[] }>("/api/admin/team").then(setData).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  async function run(fn: () => Promise<unknown>, ok: string) {
    setError("");
    setMsg("");
    try {
      await fn();
      setMsg(ok);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (me.role !== "platform_admin") return <Note kind="info">The team page is for platform admins.</Note>;

  return (
    <>
      <h1 className="admin-title">Team</h1>
      {error && <Note kind="err">{error}</Note>}
      {msg && <Note kind="ok">{msg}</Note>}

      <Card title="New stores">
        <label className="admin-radio">
          <input type="radio" checked={data?.assignment !== "manual"} onChange={() => run(() => api("/api/admin/team/assignment", { body: { mode: "round_robin" } }), "New stores go to onboarding managers in turn")} />
          Round robin: each new store goes to the active onboarding manager who was assigned least recently (a platform admin if there are none)
        </label>
        <label className="admin-radio">
          <input type="radio" checked={data?.assignment === "manual"} onChange={() => run(() => api("/api/admin/team/assignment", { body: { mode: "manual" } }), "New stores stay unassigned until you pick someone")} />
          Manual: new stores stay unassigned until an admin picks someone on the Onboarding page
        </label>
      </Card>

      <Card bodyPadding={false} style={{ marginTop: 14 }}>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead><tr><th>Name</th><th>Role</th><th>Open stores</th><th>Booking link</th><th>Last assigned</th><th>Status</th><th /></tr></thead>
            <tbody>
              {data?.users.map((u) => (
                <tr key={u.id}>
                  <td><b>{u.name}</b><div className="setup-muted">{u.email}{u.phone ? ` · ${u.phone}` : ""}{!u.hasPassword && " · no password yet"}</div></td>
                  <td>{u.role === "platform_admin" ? "Admin" : "Onboarding manager"}</td>
                  <td>{u.openStores}</td>
                  <td>{u.bookingUrl ? <a href={u.bookingUrl} target="_blank" rel="noreferrer">Open</a> : <span className="setup-muted">None</span>}</td>
                  <td>{fmtDate(u.lastAssignedAt)}</td>
                  <td><Pill tone={u.status === "active" ? "success" : "neutral"}>{u.status}</Pill></td>
                  <td className="admin-row">
                    <Button size="sm" onClick={() => setEdit(u)}>Edit</Button>
                    {u.id !== me.id && (
                      <Button size="sm" variant="ghost" onClick={() => run(() => api(`/api/admin/team/${u.id}`, { method: "PATCH", body: { status: u.status === "active" ? "disabled" : "active" } }), u.status === "active" ? `${u.name} deactivated` : `${u.name} reactivated`)}>
                        {u.status === "active" ? "Deactivate" : "Reactivate"}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title={edit ? `Edit ${edit.name}` : "Add a team member"} style={{ marginTop: 14 }}>
        {edit ? (
          <MemberForm
            value={{ name: edit.name, email: edit.email, role: edit.role, phone: edit.phone ?? "", bookingUrl: edit.bookingUrl ?? "", photoUrl: edit.photoUrl ?? "" }}
            emailLocked
            submitLabel="Save"
            onCancel={() => setEdit(null)}
            onSubmit={(v) => run(async () => { await api(`/api/admin/team/${edit.id}`, { method: "PATCH", body: { name: v.name, role: v.role, phone: v.phone, bookingUrl: v.bookingUrl, photoUrl: v.photoUrl } }); setEdit(null); }, "Saved")}
          />
        ) : (
          <MemberForm
            value={form}
            onChange={setForm}
            submitLabel="Add"
            onSubmit={(v) => run(async () => { await api("/api/admin/team", { body: v }); setForm(EMPTY); }, `${v.name} added. They set a password with “Set or reset password” on the console login.`)}
          />
        )}
      </Card>
    </>
  );
}

function MemberForm({ value, onChange, onSubmit, onCancel, submitLabel, emailLocked }: {
  value: typeof EMPTY; onChange?: (v: typeof EMPTY) => void; onSubmit: (v: typeof EMPTY) => void; onCancel?: () => void; submitLabel: string; emailLocked?: boolean;
}) {
  const [local, setLocal] = useState(value);
  const v = onChange ? value : local;
  const set = (k: keyof typeof EMPTY, x: string) => (onChange ? onChange({ ...v, [k]: x }) : setLocal({ ...v, [k]: x }));
  return (
    <form className="admin-form" onSubmit={(e) => { e.preventDefault(); onSubmit(v); }}>
      <label className="setup-field"><span>Name</span><input required value={v.name} onChange={(e) => set("name", e.target.value)} /></label>
      <label className="setup-field"><span>Email</span><input type="email" required disabled={emailLocked} value={v.email} onChange={(e) => set("email", e.target.value)} /></label>
      <label className="setup-field"><span>Role</span>
        <select value={v.role} onChange={(e) => set("role", e.target.value)}>
          <option value="poc">Onboarding manager</option>
          <option value="platform_admin">Platform admin</option>
        </select>
      </label>
      <label className="setup-field"><span>WhatsApp number</span><input value={v.phone} onChange={(e) => set("phone", e.target.value)} placeholder="+91…" /></label>
      <label className="setup-field"><span>Booking link (Cal.com / Calendly)</span><input value={v.bookingUrl} onChange={(e) => set("bookingUrl", e.target.value)} placeholder="https://cal.com/…" /></label>
      <label className="setup-field"><span>Photo URL</span><input value={v.photoUrl} onChange={(e) => set("photoUrl", e.target.value)} placeholder="https://…" /></label>
      <div className="admin-row">
        <Button type="submit" variant="primary">{submitLabel}</Button>
        {onCancel && <Button type="button" onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  );
}
