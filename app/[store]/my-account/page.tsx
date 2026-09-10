"use client";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";

const inputStyle: React.CSSProperties = { width: "100%", background: "#f8f9fb", border: "1px solid #d8dbe3", borderRadius: "8px", padding: "10px 12px", color: "#1e293b", fontSize: "14px", outline: "none", boxSizing: "border-box" };
const btnPrimary: React.CSSProperties = { padding: "10px 18px", borderRadius: "8px", border: "none", background: "#4f46e5", color: "white", fontSize: "13px", fontWeight: 600, cursor: "pointer" };

export default function MyAccountPage() {
  const params = useParams();
  const store = params?.store as string;

  const [email, setEmail] = useState("");
  const [role, setRole] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [message, setMessage] = useState<{ text: string; kind: "ok" | "err" } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (store !== "zyvor") return;
    fetch("/api/zyvor-auth/me").then((r) => r.json()).then((d) => {
      if (d.email) { setEmail(d.email); setRole(d.role); }
    });
  }, [store]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    if (newPassword !== confirmPassword) {
      setMessage({ text: "New passwords don't match", kind: "err" });
      return;
    }
    setSaving(true);
    const res = await fetch("/api/zyvor-auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    setSaving(false);
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setMessage({ text: d.error ?? "Failed to change password", kind: "err" });
      return;
    }
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setMessage({ text: "Password updated.", kind: "ok" });
  }

  if (store !== "zyvor") {
    return <div style={{ padding: "40px", color: "#94a0b8" }}>My Account is only available on the Zyvor dashboard.</div>;
  }

  return (
    <div style={{ padding: "24px 20px", maxWidth: "480px", margin: "0 auto" }}>
      <h1 style={{ fontSize: "20px", fontWeight: 700, color: "#1e293b", margin: "0 0 4px" }}>My Account</h1>
      <p style={{ fontSize: "12px", color: "#94a0b8", marginBottom: "20px" }}>{email} · <span style={{ textTransform: "capitalize" }}>{role}</span></p>

      <div style={{ background: "#ffffff", border: "1px solid #e7e9ef", borderRadius: "12px", padding: "20px" }}>
        <div style={{ fontSize: "14px", fontWeight: 600, color: "#1e293b", marginBottom: "14px" }}>Change Password</div>
        <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#52607a", marginBottom: "6px", fontWeight: 600 }}>CURRENT PASSWORD</label>
            <input type="password" required autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} style={inputStyle} />
          </div>
          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#52607a", marginBottom: "6px", fontWeight: 600 }}>NEW PASSWORD</label>
            <input type="password" required minLength={8} autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} style={inputStyle} placeholder="At least 8 characters" />
          </div>
          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#52607a", marginBottom: "6px", fontWeight: 600 }}>CONFIRM NEW PASSWORD</label>
            <input type="password" required autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} style={inputStyle} />
          </div>
          {message && (
            <div style={{
              background: message.kind === "ok" ? "rgba(16,185,129,0.08)" : "rgba(239,68,68,0.08)",
              border: `1px solid ${message.kind === "ok" ? "rgba(16,185,129,0.25)" : "rgba(239,68,68,0.25)"}`,
              borderRadius: "8px", padding: "10px 12px", fontSize: "13px",
              color: message.kind === "ok" ? "#059669" : "#dc2626",
            }}>
              {message.text}
            </div>
          )}
          <button type="submit" disabled={saving} style={btnPrimary}>{saving ? "Saving…" : "Update Password"}</button>
        </form>
      </div>
    </div>
  );
}
