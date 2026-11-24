"use client";
import Link from "next/link";
import ShipMantraLogo from "./brand/ShipMantraLogo";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { addStore, getClientStore, isStoreId, type StoreId, type StoreInfo, requireStoreInfo } from "@/lib/stores";
import { isTrackHost } from "@/lib/isTrackHost";
import { isTowishTrackHost } from "@/lib/isTowishTrackHost";
import type { ModuleKey } from "@/lib/zyvorModules";
import { storeHas } from "@/lib/storeFeatures";
import { isChromelessPath } from "@/lib/chromeless";
import ThemePicker from "./ThemePicker";
import type { ThemeId } from "@/lib/themes";

const NAV: { href: string; label: string; module: ModuleKey; icon: React.ReactNode }[] = [
  {
    href: "/",
    module: "today",
    label: "Today",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        <polyline points="9 22 9 12 15 12 15 22" />
      </svg>
    ),
  },
  {
    href: "/pnl",
    module: "pnl",
    label: "P&L",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="12" y1="1" x2="12" y2="23" />
        <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
      </svg>
    ),
  },
  {
    href: "/meta",
    module: "meta",
    label: "Meta Ads",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
      </svg>
    ),
  },
  {
    href: "/analytics",
    module: "analytics",
    label: "Analytics",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 3v18h18" />
        <path d="M7 16l4-5 3 3 5-7" />
      </svg>
    ),
  },
  {
    href: "/diagnosis",
    module: "diagnosis",
    label: "Diagnosis",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="11" cy="11" r="7" />
        <path d="m21 21-4.3-4.3" />
        <path d="M8 11h2l1-2 1.5 4 1-2H15" />
      </svg>
    ),
  },
  {
    href: "/support",
    module: "support",
    label: "Customer Support",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
    ),
  },
  {
    href: "/inventory",
    module: "inventory",
    label: "Inventory",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
        <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
        <line x1="12" y1="22.08" x2="12" y2="12" />
      </svg>
    ),
  },
  {
    href: "/shipping",
    module: "shipping",
    label: "Shipping",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="1" y="3" width="15" height="13" rx="1" />
        <path d="M16 8h4l3 3v5h-7V8z" />
        <circle cx="5.5" cy="18.5" r="2.5" />
        <circle cx="18.5" cy="18.5" r="2.5" />
      </svg>
    ),
  },
  {
    href: "/expenses",
    module: "expenses",
    label: "Expenses",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="1" y="4" width="22" height="16" rx="2" ry="2" />
        <line x1="1" y1="10" x2="23" y2="10" />
      </svg>
    ),
  },
  {
    href: "/automation-shopify",
    module: "content",
    label: "Content",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
        <circle cx="8.5" cy="8.5" r="1.5" />
        <polyline points="21 15 16 10 5 21" />
      </svg>
    ),
  },
  {
    href: "/whatsapp",
    module: "whatsapp",
    label: "WhatsApp",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
      </svg>
    ),
  },
  {
    href: "/prompt",
    module: "prompt",
    label: "Notes",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
      </svg>
    ),
  },
  {
    href: "/settings",
    module: "settings",
    label: "Settings",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </svg>
    ),
  },
];

// Zyvor-only extra nav entries — not part of the gate-able module list itself
// (My Account is always allowed; System Users is admin-role-gated, not
// module-list-gated — see lib/zyvorAuth.ts's ADMIN_ONLY_MODULES).
const ACCOUNT_ICON = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
    <circle cx="12" cy="7" r="4" />
  </svg>
);
const USERS_ICON = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </svg>
);
// AI Calling (Zyvor-only, admin-gated + feature-flagged — see
// lib/zyvorModules.ts's ADMIN_ONLY_MODULES and the aiCallingEnabled fetch
// below). Deliberately NOT in the shared NAV array below: NAV renders
// unconditionally for Towish/Shukham (`!isZyvorStore ? NAV : ...`), and this
// feature doesn't exist for those brands at all.
const AI_CALLING_ICON = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z" />
    <circle cx="18" cy="6" r="3" fill="currentColor" stroke="none" />
  </svg>
);

// AI Agents (Zyvor-only, 2026-10-18): live view of the AI agents. Zyvor-only
// for the same reason as AI Calling above.
const AI_AGENTS_ICON = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="4" y="8" width="16" height="12" rx="3" />
    <path d="M12 8V4" />
    <circle cx="12" cy="3" r="1" />
    <circle cx="9" cy="14" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="15" cy="14" r="1.2" fill="currentColor" stroke="none" />
    <path d="M2 13v3M22 13v3" />
  </svg>
);

// Menu groups (reskin 2026-11-18). Rendering layer only: visibility is
// decided first (visibleNav below), then items are bucketed into these
// groups in this order. A group whose items are all filtered out is not
// shown. Anything not listed lands at the end of the last group.
const NAV_GROUPS: { label: string; hrefs: string[] }[] = [
  { label: "Overview", hrefs: ["/", "/pnl", "/analytics", "/diagnosis"] },
  { label: "Orders", hrefs: ["/shipping", "/inventory"] },
  { label: "Growth", hrefs: ["/meta", "/automation-shopify", "/whatsapp"] },
  { label: "Customers", hrefs: ["/support"] },
  { label: "AI workforce", hrefs: ["/ai-agents", "/ai-calling", "/prompt"] },
  { label: "Admin", hrefs: ["/expenses", "/system-users", "/settings"] },
];
// Shown in the footer instead of a group.
const FOOTER_HREFS = new Set(["/my-account"]);

// locked: signup store module shown blurred with "Unlock after onboarding";
// links to the /locked preview page instead of the module.
type NavItem = (typeof NAV)[number] & { locked?: boolean };

const LOCK_ICON = (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="4" y="11" width="16" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);

function groupNav(items: NavItem[]): { label: string; items: NavItem[] }[] {
  const byHref = new Map(items.map((i) => [i.href, i]));
  const placed = new Set<string>();
  const groups = NAV_GROUPS.map((g) => ({
    label: g.label,
    items: g.hrefs.flatMap((h) => {
      const it = byHref.get(h);
      if (!it) return [];
      placed.add(h);
      return [it];
    }),
  }));
  const rest = items.filter((i) => !placed.has(i.href) && !FOOTER_HREFS.has(i.href));
  if (rest.length) groups[groups.length - 1].items.push(...rest);
  return groups.filter((g) => g.items.length > 0);
}

function initialsOf(email: string | null | undefined): string {
  const local = (email ?? "").split("@")[0].replace(/[^a-zA-Z0-9]+/g, " ").trim();
  if (!local) return "?";
  const parts = local.split(" ");
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : local.slice(0, 2)).toUpperCase();
}

export default function Sidebar({ currentStore, theme }: { currentStore?: StoreInfo | null; theme: ThemeId }) {
  if (currentStore && typeof window !== "undefined") addStore(currentStore);
  const pathname = usePathname();
  const router = useRouter();
  const [cookieStore, setCookieStore] = useState<StoreId | null>(null);
  const navScrollRef = useRef<HTMLElement>(null);
  const [atStart, setAtStart] = useState(true);
  const [atEnd, setAtEnd] = useState(false);
  // Zyvor-only: who's logged in and what they're allowed to see. null while
  // loading (nav renders empty rather than briefly flashing modules the user
  // may not have) — towish/shukham never touch this, they keep the full NAV.
  const [zyvorAccess, setZyvorAccess] = useState<{ role: string; modules: ModuleKey[]; locked: ModuleKey[]; aiCallingEnabled: boolean; email?: string } | null>(null);

  useEffect(() => {
    setCookieStore(getClientStore());
  }, [pathname]);

  // Per-user stores (own logins + module permissions): Zyvor, Towish since
  // 2026-09-25, and every signup store. Named isZyvorStore for history.
  const isZyvorStore = storeHas(pathname.split("/")[1], "per-user-auth");
  useEffect(() => {
    if (!isZyvorStore) { setZyvorAccess(null); return; }
    let cancelled = false;
    fetch("/api/zyvor-auth/me").then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!cancelled && d) setZyvorAccess({ role: d.role, modules: d.modules, locked: d.locked ?? [], aiCallingEnabled: !!d.aiCallingEnabled, email: d.email });
    });
    return () => { cancelled = true; };
  }, [isZyvorStore, pathname]);

  // Drives the bottom-nav edge fades — hidden once that side is fully
  // scrolled into view so the hint never claims there's more when there isn't.
  useEffect(() => {
    const el = navScrollRef.current;
    if (!el) return;
    const update = () => {
      setAtStart(el.scrollLeft <= 2);
      setAtEnd(el.scrollLeft + el.clientWidth >= el.scrollWidth - 2);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      el.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [pathname]);

  async function handleLogout() {
    if (isZyvorStore) {
      const brand = pathname.split("/")[1];
      await fetch("/api/zyvor-auth/logout", { method: "POST" });
      router.push(`/${brand}-login`);
      return;
    }
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
  }

  if (isChromelessPath(pathname) || pathname === "/select-store" || pathname === "/track" || pathname === "/towish-track" || pathname === "/zyvor-login" || pathname === "/towish-login" || isTrackHost() || isTowishTrackHost()) return null;

  // The URL segment is the source of truth; the cookie covers first paint.
  const seg1 = pathname.split("/")[1];
  const store: StoreId = (isStoreId(seg1) ? seg1 : null) ?? cookieStore ?? "towish";
  const s = requireStoreInfo(store);
  const base = `/${store}`;
  const rest = pathname.slice(base.length) || "/";

  // Towish/Shukham: unchanged, full NAV. Zyvor: filtered to granted modules
  // (server already enforces this regardless — this is just so the menu
  // matches what's actually reachable), plus My Account for everyone and
  // System Users for admins only. Signup stores also list their locked
  // modules (zyvorAccess.locked), blurred.
  const isLocked = (m: ModuleKey) => !!zyvorAccess?.locked.includes(m);
  const visibleNav: NavItem[] = (!isZyvorStore
    ? NAV
    : zyvorAccess
      ? [
          ...NAV.flatMap((item) => (isLocked(item.module) ? [{ ...item, locked: true }] : zyvorAccess.modules.includes(item.module) ? [item] : [])),
          ...(isLocked("ai-calling")
            ? [{ href: "/ai-calling", module: "ai-calling" as ModuleKey, label: "AI Calling", icon: AI_CALLING_ICON, locked: true }]
            : zyvorAccess.modules.includes("ai-calling") && zyvorAccess.aiCallingEnabled
              ? [{ href: "/ai-calling", module: "ai-calling" as ModuleKey, label: "AI Calling", icon: AI_CALLING_ICON }]
              : []),
          ...(isLocked("ai-agents")
            ? [{ href: "/ai-agents", module: "ai-agents" as ModuleKey, label: "AI Agents", icon: AI_AGENTS_ICON, locked: true }]
            : storeHas(store, "ai-agents") && zyvorAccess.modules.includes("ai-agents")
              ? [{ href: "/ai-agents", module: "ai-agents" as ModuleKey, label: "AI Agents", icon: AI_AGENTS_ICON }]
              : []),
          { href: "/my-account", module: "today" as ModuleKey, label: "My Account", icon: ACCOUNT_ICON },
          ...(zyvorAccess.role === "admin" ? [{ href: "/system-users", module: "system-users" as ModuleKey, label: "System Users", icon: USERS_ICON }] : []),
        ]
      : []
  );
  const groups = groupNav(visibleNav);
  const accountItem = visibleNav.find((i) => FOOTER_HREFS.has(i.href));
  // Mobile bottom bar: same items, flattened in group order, footer items last.
  const mobileNav = [...groups.flatMap((g) => g.items), ...(accountItem ? [accountItem] : [])];
  const isActive = (href: string) => (href === "/" ? rest === "/" : rest.startsWith(href));
  const hrefFor = (href: string) => (href === "/" ? base : `${base}${href}`);
  const linkFor = (item: NavItem) => (item.locked ? `${base}/locked?m=${item.module}` : hrefFor(item.href));

  return (
    <>
      {/* Desktop sidebar */}
      <aside
        data-store={store}
        style={{
          position: "fixed",
          top: 0,
          left: 0,
          width: "248px",
          height: "100vh",
          background: "var(--sidebar-bg)",
          borderRight: "1px solid var(--sidebar-border)",
          display: "flex",
          flexDirection: "column",
          zIndex: 200,
          overflowY: "auto",
        }}
        className="sidebar-desktop"
      >
        {/* Store card — replaces the brand block + switcher pill; same link. */}
        <div style={{ padding: "14px 12px 10px" }}>
          <Link
            href="/select-store"
            className="sidebar-store-card"
            style={{ display: "flex", alignItems: "center", gap: "10px", padding: "9px 10px", borderRadius: "10px", background: "var(--sidebar-card)", border: "1px solid var(--sidebar-hairline)", textDecoration: "none" }}
          >
            <div
              style={{
                width: "32px",
                height: "32px",
                background: s.logo ? "transparent" : s.color,
                borderRadius: "8px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontWeight: 800,
                fontSize: "15px",
                color: "white",
                flexShrink: 0,
                overflow: "hidden",
              }}
            >
              {/* next/image's /_next/image optimizer 400s in this prod setup
                  (see project_zyvor_tracking_page_restyle memory) — plain img
                  sidesteps it. object-fit:contain keeps the source aspect
                  ratio inside the fixed box instead of stretching it. */}
              {s.logo ? (
                <img src={s.logo} alt={`${s.name} logo`} width={32} height={32} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
              ) : (
                s.initial
              )}
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: 700, fontSize: "13.5px", color: "var(--sidebar-text-strong)", lineHeight: 1.2 }}>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.name}</span>
                <span className="pulse-dot" style={{ width: "7px", height: "7px", background: "#22b07d", borderRadius: "50%", flexShrink: 0 }} />
              </div>
              <div style={{ fontSize: "11px", color: "var(--sidebar-text-muted)", lineHeight: 1.3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {s.domain}
              </div>
            </div>
            <span style={{ fontSize: "11px", fontWeight: 600, color: "var(--sidebar-text)", whiteSpace: "nowrap", flexShrink: 0 }}>Switch ⇄</span>
          </Link>
          <ThemePicker initial={theme} />
        </div>

        {/* Nav */}
        <nav aria-label="Main" style={{ padding: "4px 12px 12px", flex: 1 }}>
          {groups.map((g) => (
            <div key={g.label} style={{ marginTop: "12px" }}>
              <div style={{ fontSize: "11px", fontWeight: 600, color: "var(--sidebar-text-muted)", padding: "0 10px 6px" }}>{g.label}</div>
              {g.items.map((item) => {
                if (item.locked) {
                  return (
                    <Link
                      key={item.href}
                      href={linkFor(item)}
                      title="Unlock after onboarding"
                      className="sidebar-nav-item"
                      style={{ display: "flex", alignItems: "center", gap: "10px", minHeight: "36px", padding: "4px 10px", borderRadius: "8px", marginBottom: "1px", textDecoration: "none", color: "var(--sidebar-text-muted)", fontSize: "13.5px", fontWeight: 450 }}
                    >
                      <span className="sidebar-icon" style={{ display: "inline-flex", filter: "blur(1px)", opacity: 0.6 }}>{item.icon}</span>
                      <span style={{ flex: 1, minWidth: 0, lineHeight: 1.2 }}>
                        <span style={{ display: "block", filter: "blur(1.2px)", opacity: 0.7 }}>{item.label}</span>
                        <span style={{ display: "block", fontSize: "10.5px", color: "var(--sidebar-text-muted)", marginTop: "2px" }}>Unlock after onboarding</span>
                      </span>
                      <span style={{ display: "inline-flex", flexShrink: 0 }}>{LOCK_ICON}</span>
                    </Link>
                  );
                }
                const active = isActive(item.href);
                return (
                  <Link
                    key={item.href}
                    href={hrefFor(item.href)}
                    aria-current={active ? "page" : undefined}
                    className="sidebar-nav-item"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "10px",
                      height: "36px",
                      padding: "0 10px",
                      borderRadius: "8px",
                      marginBottom: "1px",
                      textDecoration: "none",
                      color: active ? "var(--sidebar-text-strong)" : "var(--sidebar-text)",
                      background: active ? "var(--sidebar-active-bg)" : "transparent",
                      boxShadow: active ? "inset 2px 0 0 var(--accent)" : "none",
                      fontSize: "13.5px",
                      fontWeight: active ? 600 : 450,
                      transition: "background 0.15s, color 0.15s",
                    }}
                  >
                    <span className="sidebar-icon" style={{ color: active ? "var(--sidebar-icon-active)" : "inherit", display: "inline-flex", transition: "color 0.15s" }}>
                      {item.icon}
                    </span>
                    {item.label}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        {/* Footer: My Account (when the store has it) + Sign Out. */}
        <div style={{ padding: "10px 12px 14px", borderTop: "1px solid var(--sidebar-border)", display: "flex", alignItems: "center", gap: "6px" }}>
          {accountItem ? (
            <Link
              href={hrefFor(accountItem.href)}
              aria-current={isActive(accountItem.href) ? "page" : undefined}
              className="sidebar-nav-item"
              style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: "10px", padding: "6px 8px", borderRadius: "8px", textDecoration: "none", background: isActive(accountItem.href) ? "var(--sidebar-active-bg)" : "transparent", boxShadow: isActive(accountItem.href) ? "inset 2px 0 0 var(--accent)" : "none" }}
            >
              <span aria-hidden style={{ width: "30px", height: "30px", borderRadius: "50%", background: "var(--accent-soft)", color: "var(--accent-text)", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: "11.5px", fontWeight: 700, flexShrink: 0 }}>
                {initialsOf(zyvorAccess?.email)}
              </span>
              <span style={{ minWidth: 0 }}>
                <span style={{ display: "block", fontSize: "13px", fontWeight: 600, color: "var(--sidebar-text-strong)", lineHeight: 1.2 }}>{accountItem.label}</span>
                {zyvorAccess?.role && <span style={{ display: "block", fontSize: "11px", color: "var(--sidebar-text-muted)", lineHeight: 1.3, textTransform: "capitalize" }}>{zyvorAccess.role}</span>}
              </span>
            </Link>
          ) : (
            <span style={{ flex: 1 }} />
          )}
          <button
            onClick={handleLogout}
            className="sidebar-signout"
            title="Sign Out"
            aria-label="Sign Out"
            style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: "36px", height: "36px", flexShrink: 0, borderRadius: "8px", border: "1px solid var(--sidebar-hairline)", background: "transparent", color: "var(--sidebar-text-muted)", cursor: "pointer" }}
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <polyline points="16 17 21 12 16 7" />
              <line x1="21" y1="12" x2="9" y2="12" />
            </svg>
          </button>
        </div>
        <a
          href="https://shipmantra.in"
          target="_blank"
          rel="noopener noreferrer"
          style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "6px", padding: "0 12px 12px", fontSize: "11px", color: "var(--sidebar-text-muted)", textDecoration: "none" }}
        >
          <ShipMantraLogo variant="mark" theme="light" size={14} title="" />
          Powered by ShipMantra
        </a>
      </aside>

      {/* Mobile bottom nav — same sidebar tokens, so a Zyvor user switching
          to a small screen still sees the navy nav instead of it snapping
          back to white. Wrapped in a relative box so the edge-fade overlays
          below can sit on top of the scroll container without scrolling
          along with it (a fade painted inside the scrollable element itself
          would just scroll out of view with the content). */}
      <div
        style={{ position: "fixed", bottom: 0, left: 0, right: 0, height: "56px", zIndex: 200 }}
        className="sidebar-mobile"
      >
        <nav
          ref={navScrollRef}
          data-store={store}
          style={{
            position: "absolute",
            inset: 0,
            background: "var(--sidebar-bg)",
            borderTop: "1px solid var(--sidebar-border)",
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-start",
            overflowX: "auto",
            WebkitOverflowScrolling: "touch",
            scrollBehavior: "smooth",
            scrollSnapType: "x proximity",
            overscrollBehaviorX: "contain",
            touchAction: "pan-x",
            padding: "0 4px",
          }}
          className="scrollbar-thin"
        >
          {mobileNav.map((item) => {
            const active = !item.locked && isActive(item.href);
            return (
              <Link
                key={item.href}
                href={linkFor(item)}
                title={item.locked ? "Unlock after onboarding" : undefined}
                aria-current={active ? "page" : undefined}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: "3px",
                  padding: "8px 12px",
                  borderRadius: "8px",
                  textDecoration: "none",
                  color: active ? "var(--sidebar-icon-active)" : "var(--sidebar-text-muted)",
                  fontSize: "10px",
                  fontWeight: active ? 600 : 400,
                  flexShrink: 0,
                  minWidth: "58px",
                  opacity: item.locked ? 0.45 : 1,
                  whiteSpace: "nowrap",
                  scrollSnapAlign: "start",
                }}
              >
                {item.icon}
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        {/* Edge fades hint that more items sit off-screen — each one fades
            out once its side is fully scrolled into view, so it never lies
            about there being more to swipe to. */}
        <div
          aria-hidden
          style={{
            position: "absolute", top: 0, bottom: 0, left: 0, width: "28px",
            background: "linear-gradient(to right, var(--sidebar-bg-solid), transparent)",
            pointerEvents: "none",
            opacity: atStart ? 0 : 1,
            transition: "opacity 0.15s",
          }}
        />
        <div
          aria-hidden
          style={{
            position: "absolute", top: 0, bottom: 0, right: 0, width: "28px",
            background: "linear-gradient(to left, var(--sidebar-bg-solid), transparent)",
            pointerEvents: "none",
            opacity: atEnd ? 0 : 1,
            transition: "opacity 0.15s",
          }}
        />
      </div>
    </>
  );
}
