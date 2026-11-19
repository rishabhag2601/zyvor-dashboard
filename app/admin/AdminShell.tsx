"use client";
import { createContext, useContext, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import ShipMantraLogo from "@/app/components/brand/ShipMantraLogo";
import { Note } from "@/app/components/ui";

// Frame of the platform console: top bar with section links and the signed-in
// team member. Sessions are platform_session (lib/platformAuth.ts), never a
// store's.
export interface ConsoleUser {
  id: number;
  email: string;
  name: string;
  role: "platform_admin" | "poc";
}

const UserContext = createContext<ConsoleUser | null>(null);
export const useConsoleUser = () => useContext(UserContext);

export async function api<T = Record<string, unknown>>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const r = await fetch(url, {
    method: init?.method ?? (init?.body ? "POST" : "GET"),
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) window.location.href = "/admin/login";
  if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
  return d as T;
}

export default function AdminShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const [user, setUser] = useState<ConsoleUser | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<{ user: ConsoleUser }>("/api/admin/me").then((d) => setUser(d.user)).catch((e: Error) => setError(e.message));
  }, []);

  const links = [
    { href: "/admin", label: "Onboarding" },
    { href: "/admin/stores", label: "All stores" },
    ...(user?.role === "platform_admin" ? [{ href: "/admin/team", label: "Team" }] : []),
  ];

  return (
    <div className="admin-page">
      <header className="admin-bar">
        <div className="admin-brand">
          <ShipMantraLogo theme="dark" size={28} />
          <span className="admin-brand-tag">Console</span>
        </div>
        <nav className="admin-nav">
          {links.map((l) => (
            <Link key={l.href} href={l.href} className={path === l.href ? "active" : undefined}>{l.label}</Link>
          ))}
        </nav>
        {user && (
          <div className="admin-user">
            <span>{user.name} · {user.role === "platform_admin" ? "Admin" : "Onboarding manager"}</span>
            <button type="button" className="ui-btn ui-btn-ghost sm" onClick={async () => { await fetch("/api/admin/logout", { method: "POST" }); window.location.href = "/admin/login"; }}>Sign out</button>
          </div>
        )}
      </header>
      <div className="admin-body">
        {error && <Note kind="err">{error}</Note>}
        {user && <UserContext.Provider value={user}>{children}</UserContext.Provider>}
      </div>
    </div>
  );
}

export function fmtDate(iso: string | null, withTime = false): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-IN", {
    day: "numeric", month: "short", year: withTime ? undefined : "numeric",
    ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
    timeZone: "Asia/Kolkata",
  });
}
