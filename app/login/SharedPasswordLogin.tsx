"use client";
import { useState } from "react";

export default function SharedPasswordLogin() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      if (res.ok) {
        window.location.href = "/";
      } else {
        setError("Invalid username or password");
      }
    } catch {
      setError("Something went wrong. Try again.");
    }
    setLoading(false);
  }

  return (
    <div style={{ minHeight: "100vh", background: "#f8f9fb", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px" }}>
      <div style={{ background: "#ffffff", border: "1px solid #e7e9ef", borderRadius: "16px", padding: "40px 36px", width: "100%", maxWidth: "380px" }}>
        {/* Logo */}
        <div style={{ textAlign: "center", marginBottom: "32px" }}>
          <div style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: "48px", height: "48px", background: "linear-gradient(135deg, #4f46e5, #2563eb)", borderRadius: "13px", fontWeight: 800, fontSize: "22px", color: "white", marginBottom: "14px" }}>
            T
          </div>
          <div style={{ fontSize: "20px", fontWeight: 700, color: "#1e293b", letterSpacing: "-0.02em" }}>ToWish Dashboard</div>
          <div style={{ fontSize: "13px", color: "#94a0b8", marginTop: "4px" }}>Sign in to continue</div>
        </div>

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#52607a", marginBottom: "6px", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em" }}>
              Username
            </label>
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
              style={{ width: "100%", background: "#f8f9fb", border: "1px solid #d8dbe3", borderRadius: "8px", padding: "10px 12px", color: "#1e293b", fontSize: "14px", outline: "none", boxSizing: "border-box" }}
              placeholder="Enter username"
            />
          </div>

          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#52607a", marginBottom: "6px", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em" }}>
              Password
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
              style={{ width: "100%", background: "#f8f9fb", border: "1px solid #d8dbe3", borderRadius: "8px", padding: "10px 12px", color: "#1e293b", fontSize: "14px", outline: "none", boxSizing: "border-box" }}
              placeholder="Enter password"
            />
          </div>

          {error && (
            <div style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.25)", borderRadius: "8px", padding: "10px 12px", fontSize: "13px", color: "#dc2626" }}>
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading || !username || !password}
            style={{ background: loading ? "#6366f1" : "#4f46e5", border: "none", borderRadius: "8px", padding: "12px", color: "#ffffff", fontSize: "14px", fontWeight: 600, cursor: loading ? "wait" : "pointer", marginTop: "4px", transition: "background 0.15s" }}
          >
            {loading ? "Signing in…" : "Sign In"}
          </button>
        </form>
      </div>
    </div>
  );
}
