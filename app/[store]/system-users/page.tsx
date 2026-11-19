"use client";
import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { ALL_MODULES, EMPLOYEE_ASSIGNABLE_MODULES, DEFAULT_EMPLOYEE_MODULES, type ModuleKey } from "@/lib/zyvorModules";
import { storeHas } from "@/lib/storeFeatures";

interface UserRow {
  id: number;
  email: string;
  name: string | null;
  role: "admin" | "employee";
  status: "active" | "disabled";
  modules: ModuleKey[] | null; // null for admins (implicitly all)
  hasPassword: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

const card: React.CSSProperties = { background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px" };
const inputStyle: React.CSSProperties = { width: "100%", background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "8px", padding: "9px 11px", color: "#101a33", fontSize: "13px", outline: "none", boxSizing: "border-box" };
const btnPrimary: React.CSSProperties = { padding: "9px 16px", borderRadius: "8px", border: "none", background: "#4a54e1", color: "white", fontSize: "13px", fontWeight: 600, cursor: "pointer" };
const btnGhost: React.CSSProperties = { padding: "8px 14px", borderRadius: "8px", border: "1px solid #d6dbe6", background: "transparent", color: "#4a5670", fontSize: "12px", fontWeight: 600, cursor: "pointer" };

function ModuleChecklist({ role, selected, onChange }: { role: "admin" | "employee"; selected: ModuleKey[]; onChange: (m: ModuleKey[]) => void }) {
  const list = role === "admin" ? ALL_MODULES : EMPLOYEE_ASSIGNABLE_MODULES;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "8px" }} className="grid-stack-mobile">
      {list.map((m) => {
        const checked = role === "admin" ? true : selected.includes(m.key);
        return (
          <label key={m.key} style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", color: role === "admin" ? "#8a94aa" : "#101a33", cursor: role === "admin" ? "default" : "pointer" }}>
            <input
              type="checkbox"
              checked={checked}
              disabled={role === "admin"}
              onChange={(e) => {
                if (e.target.checked) onChange([...selected, m.key]);
                else onChange(selected.filter((k) => k !== m.key));
              }}
            />
            {m.label}
          </label>
        );
      })}
    </div>
  );
}

function Modal({ title, onClose, children, width = "460px" }: { title: string; onClose: () => void; children: React.ReactNode; width?: string }) {
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100, padding: "20px" }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: "#ffffff", borderRadius: "12px", padding: "22px", width, maxWidth: "95vw", maxHeight: "88vh", overflowY: "auto", boxSizing: "border-box" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
          <div style={{ fontSize: "15px", fontWeight: 700, color: "#101a33" }}>{title}</div>
          <button onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", fontSize: "18px", color: "#8a94aa" }}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export default function SystemUsersPage() {
  const params = useParams();
  const store = params?.store as string;

  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [resettingId, setResettingId] = useState<number | null>(null);

  const [formEmail, setFormEmail] = useState("");
  const [formName, setFormName] = useState("");
  const [formPassword, setFormPassword] = useState("");
  const [formRole, setFormRole] = useState<"admin" | "employee">("employee");
  const [formModules, setFormModules] = useState<ModuleKey[]>(DEFAULT_EMPLOYEE_MODULES);
  const [saving, setSaving] = useState(false);
  const [resetPassword, setResetPassword] = useState("");

  const load = useCallback(async () => {
    setError("");
    const res = await fetch("/api/zyvor-users");
    if (!res.ok) {
      setError(res.status === 403 ? "Admin access required." : "Failed to load users.");
      setUsers([]);
      return;
    }
    const data = await res.json();
    setUsers(data.users);
  }, []);

  useEffect(() => { load(); }, [load]);

  function openCreate() {
    setFormEmail("");
    setFormName("");
    setFormPassword("");
    setFormRole("employee");
    setFormModules([...DEFAULT_EMPLOYEE_MODULES]);
    setCreating(true);
  }

  function openEdit(u: UserRow) {
    setFormEmail(u.email);
    setFormName(u.name ?? "");
    setFormRole(u.role);
    setFormModules(u.modules ?? []);
    setEditingId(u.id);
  }

  async function submitCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    const res = await fetch("/api/zyvor-users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: formEmail, name: formName, password: formPassword, role: formRole, modules: formModules }),
    });
    setSaving(false);
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setError(d.error ?? "Failed to create user");
      return;
    }
    setCreating(false);
    load();
  }

  async function submitEdit(e: React.FormEvent) {
    e.preventDefault();
    if (editingId == null) return;
    setSaving(true);
    setError("");
    const res = await fetch(`/api/zyvor-users/${editingId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: formRole, modules: formModules }),
    });
    setSaving(false);
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setError(d.error ?? "Failed to update user");
      return;
    }
    setEditingId(null);
    load();
  }

  async function toggleStatus(u: UserRow) {
    const nextStatus = u.status === "active" ? "disabled" : "active";
    const res = await fetch(`/api/zyvor-users/${u.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: nextStatus }),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      alert(d.error ?? "Failed to update status");
      return;
    }
    load();
  }

  async function removeUser(u: UserRow) {
    if (!confirm(`Delete ${u.email}? This can't be undone.`)) return;
    const res = await fetch(`/api/zyvor-users/${u.id}`, { method: "DELETE" });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      alert(d.error ?? "Failed to delete user");
      return;
    }
    load();
  }

  async function submitReset(e: React.FormEvent) {
    e.preventDefault();
    if (resettingId == null) return;
    setSaving(true);
    const res = await fetch(`/api/zyvor-users/${resettingId}/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ newPassword: resetPassword }),
    });
    setSaving(false);
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      alert(d.error ?? "Failed to reset password");
      return;
    }
    setResettingId(null);
    setResetPassword("");
    alert("Password reset.");
  }

  if (!storeHas(store, "account-pages")) {
    return <div style={{ padding: "40px", color: "#8a94aa" }}>System Users is only available on the Zyvor dashboard.</div>;
  }

  return (
    <div style={{ padding: "28px 32px", maxWidth: "1100px", margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "18px", flexWrap: "wrap", gap: "10px" }}>
        <div>
          <h1 style={{ fontSize: "24px", fontWeight: 800, color: "#101a33", margin: 0 }}>System Users</h1>
          <p style={{ fontSize: "12px", color: "#8a94aa", marginTop: "3px" }}>Create accounts and control exactly which modules each person can access.</p>
        </div>
        <button style={btnPrimary} onClick={openCreate}>+ New User</button>
      </div>

      {error && <div style={{ background: "rgba(220, 47, 74,0.08)", border: "1px solid rgba(220, 47, 74,0.25)", borderRadius: "8px", padding: "10px 12px", fontSize: "13px", color: "#dc2f4a", marginBottom: "14px" }}>{error}</div>}

      <div style={{ ...card, overflow: "hidden" }}>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
            <thead>
              <tr style={{ background: "#f7f8fc", borderBottom: "1px solid #e6e9f1" }}>
                {["Email", "Name", "Login", "Role", "Status", "Modules", "Last Login", "Actions"].map((h) => (
                  <th key={h} style={{ textAlign: "left", padding: "10px 14px", fontWeight: 600, color: "#8a94aa", fontSize: "11px", textTransform: "uppercase" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {users === null ? (
                <tr><td colSpan={8} style={{ padding: "20px", textAlign: "center", color: "#8a94aa" }}>Loading…</td></tr>
              ) : users.length === 0 ? (
                <tr><td colSpan={8} style={{ padding: "20px", textAlign: "center", color: "#8a94aa" }}>No users yet.</td></tr>
              ) : (
                users.map((u) => (
                  <tr key={u.id} style={{ borderBottom: "1px solid #e6e9f1" }}>
                    <td style={{ padding: "10px 14px", color: "#101a33", fontWeight: 600, whiteSpace: "nowrap" }}>{u.email}</td>
                    <td style={{ padding: "10px 14px", color: "#4a5670", whiteSpace: "nowrap" }}>{u.name || "—"}</td>
                    <td style={{ padding: "10px 14px", color: "#4a5670", whiteSpace: "nowrap" }}>{u.hasPassword ? "Password + OTP" : "OTP only"}</td>
                    <td style={{ padding: "10px 14px", textTransform: "capitalize" }}>{u.role}</td>
                    <td style={{ padding: "10px 14px" }}>
                      <span style={{ padding: "2px 8px", borderRadius: "20px", fontSize: "11px", fontWeight: 600, background: u.status === "active" ? "rgba(15, 153, 96,0.12)" : "rgba(220, 47, 74,0.08)", color: u.status === "active" ? "#0f9960" : "#dc2f4a" }}>
                        {u.status}
                      </span>
                    </td>
                    <td style={{ padding: "10px 14px", color: "#4a5670", maxWidth: "260px" }}>
                      {u.role === "admin" ? "All modules" : (u.modules ?? []).map((m) => ALL_MODULES.find((x) => x.key === m)?.label ?? m).join(", ") || "—"}
                    </td>
                    <td style={{ padding: "10px 14px", color: "#8a94aa", whiteSpace: "nowrap" }}>
                      {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "2-digit" }) : "Never"}
                    </td>
                    <td style={{ padding: "10px 14px", whiteSpace: "nowrap" }}>
                      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                        <button style={btnGhost} onClick={() => openEdit(u)}>Edit</button>
                        <button style={btnGhost} onClick={() => { setResettingId(u.id); setResetPassword(""); }}>Reset Pwd</button>
                        <button style={btnGhost} onClick={() => toggleStatus(u)}>{u.status === "active" ? "Disable" : "Enable"}</button>
                        <button style={{ ...btnGhost, color: "#dc2f4a", borderColor: "rgba(220, 47, 74,0.3)" }} onClick={() => removeUser(u)}>Delete</button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {creating && (
        <Modal title="New User" onClose={() => setCreating(false)}>
          <form onSubmit={submitCreate} style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div>
              <label style={{ fontSize: "11px", fontWeight: 600, color: "#4a5670", display: "block", marginBottom: "4px" }}>EMAIL</label>
              <input type="email" required value={formEmail} onChange={(e) => setFormEmail(e.target.value)} style={inputStyle} />
            </div>
            <div>
              <label style={{ fontSize: "11px", fontWeight: 600, color: "#4a5670", display: "block", marginBottom: "4px" }}>NAME</label>
              <input type="text" value={formName} onChange={(e) => setFormName(e.target.value)} style={inputStyle} placeholder="Optional" />
            </div>
            <div>
              <label style={{ fontSize: "11px", fontWeight: 600, color: "#4a5670", display: "block", marginBottom: "4px" }}>INITIAL PASSWORD</label>
              <input type="text" minLength={8} value={formPassword} onChange={(e) => setFormPassword(e.target.value)} style={inputStyle} placeholder="Leave blank for OTP-only login" />
            </div>
            <div>
              <label style={{ fontSize: "11px", fontWeight: 600, color: "#4a5670", display: "block", marginBottom: "4px" }}>ROLE</label>
              <select
                value={formRole}
                onChange={(e) => {
                  const role = e.target.value as "admin" | "employee";
                  setFormRole(role);
                  setFormModules(role === "admin" ? ALL_MODULES.map((m) => m.key) : [...DEFAULT_EMPLOYEE_MODULES]);
                }}
                style={inputStyle}
              >
                <option value="employee">Employee</option>
                <option value="admin">Admin</option>
              </select>
            </div>
            <div>
              <label style={{ fontSize: "11px", fontWeight: 600, color: "#4a5670", display: "block", marginBottom: "8px" }}>MODULES</label>
              <ModuleChecklist role={formRole} selected={formModules} onChange={setFormModules} />
            </div>
            <button type="submit" disabled={saving} style={{ ...btnPrimary, marginTop: "4px" }}>{saving ? "Creating…" : "Create User"}</button>
          </form>
        </Modal>
      )}

      {editingId != null && (
        <Modal title={`Edit — ${formEmail}`} onClose={() => setEditingId(null)}>
          <form onSubmit={submitEdit} style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div>
              <label style={{ fontSize: "11px", fontWeight: 600, color: "#4a5670", display: "block", marginBottom: "4px" }}>ROLE</label>
              <select
                value={formRole}
                onChange={(e) => {
                  const role = e.target.value as "admin" | "employee";
                  setFormRole(role);
                  setFormModules(role === "admin" ? ALL_MODULES.map((m) => m.key) : formModules.filter((m) => EMPLOYEE_ASSIGNABLE_MODULES.some((x) => x.key === m)));
                }}
                style={inputStyle}
              >
                <option value="employee">Employee</option>
                <option value="admin">Admin</option>
              </select>
            </div>
            <div>
              <label style={{ fontSize: "11px", fontWeight: 600, color: "#4a5670", display: "block", marginBottom: "8px" }}>MODULES</label>
              <ModuleChecklist role={formRole} selected={formModules} onChange={setFormModules} />
            </div>
            <button type="submit" disabled={saving} style={{ ...btnPrimary, marginTop: "4px" }}>{saving ? "Saving…" : "Save Changes"}</button>
          </form>
        </Modal>
      )}

      {resettingId != null && (
        <Modal title="Reset Password" onClose={() => setResettingId(null)} width="380px">
          <form onSubmit={submitReset} style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div>
              <label style={{ fontSize: "11px", fontWeight: 600, color: "#4a5670", display: "block", marginBottom: "4px" }}>NEW PASSWORD</label>
              <input type="text" required minLength={8} value={resetPassword} onChange={(e) => setResetPassword(e.target.value)} style={inputStyle} placeholder="At least 8 characters" />
            </div>
            <button type="submit" disabled={saving} style={btnPrimary}>{saving ? "Saving…" : "Reset Password"}</button>
          </form>
        </Modal>
      )}
    </div>
  );
}
