"use client";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { storeHas } from "@/lib/storeFeatures";

const inputStyle: React.CSSProperties = { width: "100%", background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "8px", padding: "10px 12px", color: "#101a33", fontSize: "14px", outline: "none", boxSizing: "border-box" };
const btnPrimary: React.CSSProperties = { padding: "10px 18px", borderRadius: "8px", border: "none", background: "#4a54e1", color: "white", fontSize: "13px", fontWeight: 600, cursor: "pointer" };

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
    if (!storeHas(store, "account-pages")) return;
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

  if (!storeHas(store, "account-pages")) {
    return <div style={{ padding: "40px", color: "#8a94aa" }}>My Account is only available on the Zyvor dashboard.</div>;
  }

  return (
    <div style={{ padding: "28px 32px", maxWidth: "480px", margin: "0 auto" }}>
      <h1 style={{ fontSize: "24px", fontWeight: 800, color: "#101a33", margin: "0 0 4px" }}>My Account</h1>
      <p style={{ fontSize: "12px", color: "#8a94aa", marginBottom: "20px" }}>{email} · <span style={{ textTransform: "capitalize" }}>{role}</span></p>

      <div style={{ background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px", padding: "20px" }}>
        <div style={{ fontSize: "14px", fontWeight: 600, color: "#101a33", marginBottom: "14px" }}>Change Password</div>
        <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#4a5670", marginBottom: "6px", fontWeight: 600 }}>CURRENT PASSWORD</label>
            <input type="password" required autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} style={inputStyle} />
          </div>
          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#4a5670", marginBottom: "6px", fontWeight: 600 }}>NEW PASSWORD</label>
            <input type="password" required minLength={8} autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} style={inputStyle} placeholder="At least 8 characters" />
          </div>
          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#4a5670", marginBottom: "6px", fontWeight: 600 }}>CONFIRM NEW PASSWORD</label>
            <input type="password" required autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} style={inputStyle} />
          </div>
          {message && (
            <div style={{
              background: message.kind === "ok" ? "rgba(15, 153, 96,0.08)" : "rgba(220, 47, 74,0.08)",
              border: `1px solid ${message.kind === "ok" ? "rgba(15, 153, 96,0.25)" : "rgba(220, 47, 74,0.25)"}`,
              borderRadius: "8px", padding: "10px 12px", fontSize: "13px",
              color: message.kind === "ok" ? "#0f9960" : "#dc2f4a",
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
