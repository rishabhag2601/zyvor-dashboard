"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { STORES, getClientStore, type StoreId } from "@/lib/stores";
import { isTrackHost } from "@/lib/isTrackHost";
import { isTowishTrackHost } from "@/lib/isTowishTrackHost";
import type { ModuleKey } from "@/lib/zyvorModules";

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
    label: "Prompt Notes",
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

// Menu order (owner's choice, 2026-09-25). Items a user can't see are simply
// skipped; anything not listed goes to the end in its original order.
const NAV_ORDER = [
  "/", "/pnl", "/shipping", "/ai-calling", "/ai-agents", "/meta", "/analytics", "/diagnosis", "/support", "/inventory",
  "/whatsapp", "/prompt", "/automation-shopify", "/expenses", "/my-account",
  "/system-users", "/settings",
];
function navRank(href: string): number {
  const i = NAV_ORDER.indexOf(href);
  return i === -1 ? NAV_ORDER.length : i;
}

export default function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const [cookieStore, setCookieStore] = useState<StoreId | null>(null);
  const navScrollRef = useRef<HTMLElement>(null);
  const [atStart, setAtStart] = useState(true);
  const [atEnd, setAtEnd] = useState(false);
  // Zyvor-only: who's logged in and what they're allowed to see. null while
  // loading (nav renders empty rather than briefly flashing modules the user
  // may not have) — towish/shukham never touch this, they keep the full NAV.
  const [zyvorAccess, setZyvorAccess] = useState<{ role: string; modules: ModuleKey[]; aiCallingEnabled: boolean } | null>(null);

  useEffect(() => {
    setCookieStore(getClientStore());
  }, [pathname]);

  // Per-user stores (own logins + module permissions): Zyvor, and Towish since
  // 2026-09-25. Named isZyvorStore for history; true for either.
  const isZyvorStore = pathname.split("/")[1] === "zyvor" || pathname.split("/")[1] === "towish";
  useEffect(() => {
    if (!isZyvorStore) { setZyvorAccess(null); return; }
    let cancelled = false;
    fetch("/api/zyvor-auth/me").then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!cancelled && d) setZyvorAccess({ role: d.role, modules: d.modules, aiCallingEnabled: !!d.aiCallingEnabled });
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

  if (pathname === "/login" || pathname === "/select-store" || pathname === "/track" || pathname === "/towish-track" || pathname === "/zyvor-login" || pathname === "/towish-login" || isTrackHost() || isTowishTrackHost()) return null;

  // The URL segment is the source of truth; the cookie covers first paint.
  const seg1 = pathname.split("/")[1];
  const store: StoreId = (seg1 in STORES ? (seg1 as StoreId) : null) ?? cookieStore ?? "towish";
  const s = STORES[store];
  const base = `/${store}`;
  const rest = pathname.slice(base.length) || "/";

  // Towish/Shukham: unchanged, full NAV. Zyvor: filtered to granted modules
  // (server already enforces this regardless — this is just so the menu
  // matches what's actually reachable), plus My Account for everyone and
  // System Users for admins only.
  const visibleNav = (!isZyvorStore
    ? NAV
    : zyvorAccess
      ? [
          ...NAV.filter((item) => zyvorAccess.modules.includes(item.module)),
          ...(zyvorAccess.modules.includes("ai-calling") && zyvorAccess.aiCallingEnabled
            ? [{ href: "/ai-calling", module: "ai-calling" as ModuleKey, label: "AI Calling", icon: AI_CALLING_ICON }]
            : []),
          ...(store === "zyvor" && zyvorAccess.modules.includes("ai-agents")
            ? [{ href: "/ai-agents", module: "ai-agents" as ModuleKey, label: "AI Agents", icon: AI_AGENTS_ICON }]
            : []),
          { href: "/my-account", module: "today" as ModuleKey, label: "My Account", icon: ACCOUNT_ICON },
          ...(zyvorAccess.role === "admin" ? [{ href: "/system-users", module: "system-users" as ModuleKey, label: "System Users", icon: USERS_ICON }] : []),
        ]
      : []
  ).slice().sort((a, b) => navRank(a.href) - navRank(b.href));

  return (
    <>
      {/* Desktop sidebar */}
      <aside
        data-store={store}
        style={{
          position: "fixed",
          top: 0,
          left: 0,
          width: "240px",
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
        {/* Brand */}
        <div
          style={{
            padding: "20px 20px 16px",
            borderBottom: "1px solid var(--sidebar-border)",
            display: "flex",
            alignItems: "center",
            gap: "10px",
          }}
        >
          <div
            style={{
              width: "34px",
              height: "34px",
              background: s.logo ? "transparent" : s.color,
              borderRadius: "9px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontWeight: 800,
              fontSize: "16px",
              color: "white",
              flexShrink: 0,
              overflow: "hidden",
            }}
          >
            {/* next/image's /_next/image optimizer 400s in this prod setup
                (see project_zyvor_tracking_page_restyle memory) — plain img
                sidesteps it. object-fit:contain keeps the source aspect
                ratio inside the fixed 34px box instead of stretching it. */}
            {s.logo ? (
              <img src={s.logo} alt={`${s.name} logo`} width={34} height={34} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
            ) : (
              s.initial
            )}
          </div>
          <div>
            <div style={{ fontWeight: 700, fontSize: "15px", color: "var(--sidebar-text-strong)", lineHeight: 1.2 }}>
              {s.name}
            </div>
            <div style={{ fontSize: "11px", color: "var(--sidebar-text-muted)", lineHeight: 1.2 }}>
              {s.domain}
            </div>
          </div>
          <span
            className="pulse-dot"
            style={{
              width: "7px",
              height: "7px",
              background: "#0f9960",
              borderRadius: "50%",
              marginLeft: "auto",
              flexShrink: 0,
            }}
          />
        </div>

        {/* Store switcher — alpha suffixes bumped for navy (store === "zyvor")
            so the low-opacity tint tuned for a white background doesn't
            wash out to nothing against #00325e. */}
        <Link
          href="/select-store"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            margin: "10px 10px 0",
            padding: "7px 12px",
            borderRadius: "8px",
            border: `1px solid ${s.color}${store === "zyvor" ? "66" : "33"}`,
            background: `${s.color}${store === "zyvor" ? "26" : "0d"}`,
            textDecoration: "none",
            fontSize: "11px",
            fontWeight: 600,
            color: s.color,
          }}
        >
          <span>Store: {s.name}</span>
          <span style={{ fontSize: "10px", color: "var(--sidebar-text)" }}>Switch ⇄</span>
        </Link>

        {/* Nav */}
        <nav style={{ padding: "12px 10px", flex: 1 }}>
          {visibleNav.map((item) => {
            const active = item.href === "/" ? rest === "/" : rest.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href === "/" ? base : `${base}${item.href}`}
                className="sidebar-nav-item"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "10px",
                  padding: "9px 12px",
                  borderRadius: "8px",
                  marginBottom: "2px",
                  textDecoration: "none",
                  color: active ? "var(--sidebar-text-strong)" : "var(--sidebar-text)",
                  background: active ? "var(--sidebar-active-bg)" : "transparent",
                  fontSize: "13px",
                  fontWeight: active ? 600 : 400,
                  transition: "all 0.15s",
                  border: active ? "1px solid var(--sidebar-active-border)" : "1px solid transparent",
                  borderLeft: active ? `3px solid var(--sidebar-icon-active)` : "3px solid transparent",
                }}
              >
                <span
                  style={{ color: active ? "var(--sidebar-icon-active)" : "inherit", transition: "color 0.15s" }}
                >
                  {item.icon}
                </span>
                {item.label}
              </Link>
            );
          })}
        </nav>

        {/* Footer */}
        <div style={{ padding: "10px 10px 14px", borderTop: "1px solid var(--sidebar-border)" }}>
          <button
            onClick={handleLogout}
            className="sidebar-signout"
            style={{ display: "flex", alignItems: "center", gap: "10px", width: "100%", padding: "9px 12px", borderRadius: "8px", border: "1px solid transparent", background: "transparent", color: "var(--sidebar-text-muted)", fontSize: "13px", cursor: "pointer", textAlign: "left" }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <polyline points="16 17 21 12 16 7" />
              <line x1="21" y1="12" x2="9" y2="12" />
            </svg>
            Sign Out
          </button>
        </div>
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
          {visibleNav.map((item) => {
            const active = item.href === "/" ? rest === "/" : rest.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href === "/" ? base : `${base}${item.href}`}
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
