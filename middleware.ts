import { NextRequest, NextResponse } from "next/server";
import { verifySessionToken, COOKIE_NAME, LEGACY_COOKIE_NAME, LEGACY_COOKIE_UNTIL } from "@/lib/auth";
import { STORE_COOKIE, isStoreId } from "@/lib/stores";
import { verifyZyvorSessionToken, sessionCookieName, isAuthBrand, ADMIN_ONLY_MODULES, parseModules, type ModuleKey, type AuthBrand } from "@/lib/zyvorAuth";
import { resolvePageModule, resolveApiRule, resolveLiveOnlyRule, PAGE_MODULE_MAP, disabledModules } from "@/lib/zyvorAccess";
import { isStoreLive, storeNotLiveResponse } from "@/lib/storeStatus";
import { getStoreStatus } from "@/lib/storeRegistry";
import { isLegacyStoreId } from "@/lib/stores";
import { getDb } from "@/lib/db";
import { loadStoreRegistry } from "@/lib/storeRegistry";
import { verifyPlatformToken, PLATFORM_COOKIE } from "@/lib/platformAuth";

// Runs the whole middleware on the Node.js runtime (not the default edge
// sandbox) specifically so the Zyvor branch below can hit Prisma directly —
// verified working in this self-hosted (PM2 `next start`, not Vercel edge)
// setup. jose's JWT verification used by both auth systems works fine under
// either runtime, so this doesn't affect towish/shukham at all.
export const config = {
  runtime: "nodejs",
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png|opengraph-image.png|site.webmanifest|brand/|manifest.json|sw.js|offline.html|icons/|api/auth|api/ingest|api/whatsapp/webhook|api/webhooks/booking|api/internal/ndr-auto-reply-cron|api/internal/support-email-sync|api/internal/comments-sync|api/internal/ig-dm-sync|api/internal/auto-calling|api/internal/ndr-auto-raise|api/internal/ndr-ticket-followup|api/internal/shipmozo-auto-sync|api/internal/wa-process|api/internal/store-sync|api/voice-agent).*)",
  ],
};

function withStoreCookie(res: NextResponse, store: string): NextResponse {
  res.cookies.set(STORE_COOKIE, store, {
    httpOnly: false,
    secure: false,
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 30,
    path: "/",
  });
  return res;
}

// ── Per-user auth + RBAC (Zyvor, and Towish since 2026-09-25) ────────────
// Fully separate from the shared-password system below: own cookie per
// brand, own session verification, own live DB-backed module check on every
// request, users read from that brand's own DB. Shukham never reaches this.

function loginRedirect(req: NextRequest, brand: string): NextResponse {
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = `?store=${encodeURIComponent(brand)}`;
  return NextResponse.redirect(url);
}

function firstAccessiblePath(brand: AuthBrand, isAdmin: boolean, modules: ModuleKey[]): string {
  if (isAdmin) return `/${brand}`;
  const order: ModuleKey[] = ["today", "pnl", "meta", "shipping", "inventory", "expenses", "content", "prompt", "whatsapp"];
  const hit = order.find((m) => modules.includes(m));
  if (!hit) return `/${brand}/my-account`;
  const seg = Object.entries(PAGE_MODULE_MAP).find(([, v]) => v === hit)?.[0] ?? "/";
  return `/${brand}${seg === "/" ? "" : seg}`;
}

async function handleBrandRequest(req: NextRequest, pathname: string, cookieStore: string | undefined, brand: AuthBrand): Promise<NextResponse> {
  // Public within Zyvor's own system — reachable with no session at all.
  // OTP request/verify happen BEFORE a session exists (that's the point),
  // same as password login.
  if (
    pathname === "/api/zyvor-auth/login" ||
    pathname === "/api/zyvor-auth/otp/request" ||
    pathname === "/api/zyvor-auth/otp/verify"
  ) {
    return NextResponse.next();
  }

  const isApi = pathname.startsWith("/api/") || pathname.startsWith("/content-automation/api");

  // Bare/legacy page path ("/", "/pnl", …) reached while zyvor is the active
  // store — normalize into the /zyvor-prefixed URL. The redirected request
  // re-enters this function with the "zyvor" segment present and gets the
  // real session+module check below (mirrors the old system's equivalent
  // redirect at the bottom of middleware(), which never fires for zyvor
  // since it requires the OLD session cookie).
  if (!isApi && pathname.split("/")[1] !== brand) {
    const url = req.nextUrl.clone();
    url.pathname = `/${brand}${pathname === "/" ? "" : pathname}`;
    return NextResponse.redirect(url);
  }

  const cookieName = sessionCookieName(brand);
  const token = req.cookies.get(cookieName)?.value;
  const session = token ? await verifyZyvorSessionToken(token, brand) : null;

  if (!session) {
    if (isApi) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    return loginRedirect(req, brand);
  }

  // Live lookup, not trust-the-token: an admin disabling a user or changing
  // their modules takes effect on this user's very next request.
  const db = getDb(brand);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const user = await (db as any).zyvorUser.findUnique({ where: { id: session.sub } });
  if (!user || user.status !== "active") {
    if (isApi) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const res = loginRedirect(req, brand);
    res.cookies.delete(cookieName);
    return res;
  }

  const isAdmin = user.role === "admin";
  const modules = parseModules(user.modules);
  const hasModule = (m: ModuleKey): boolean => {
    if (disabledModules(brand).has(m)) return false; // not part of this brand at all
    if (isAdmin) return true; // admins bypass the stored list entirely, incl. settings/system-users
    if (ADMIN_ONLY_MODULES.has(m)) return false; // employees can never reach these no matter what's stored
    return modules.includes(m);
  };

  const syncStore = (res: NextResponse) => (cookieStore === brand ? res : withStoreCookie(res, brand));

  if (isApi) {
    // Tenant isolation: a few read routes take ?brand= / ?store= (the owner's
    // cross-brand views). A signup store's session may only name its own store.
    if (!isLegacyStoreId(brand)) {
      for (const k of ["brand", "store"]) {
        const v = req.nextUrl.searchParams.get(k);
        if (v !== null && v !== brand) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }
    const rule = resolveApiRule(pathname);
    if (!rule) return NextResponse.json({ error: "Not found" }, { status: 404 }); // fail closed on unmapped paths
    // The dashboard chatbot runs on the paid Anthropic API: not offered to
    // signup stores (owner decision pending on paid AI for client stores).
    if (!isLegacyStoreId(brand) && (pathname === "/api/chat" || pathname.startsWith("/api/chat/"))) {
      return NextResponse.json({ error: "Not available for this store" }, { status: 403 });
    }
    if (rule.anyAuthenticated) return syncStore(NextResponse.next());
    if (!rule.modules.some(hasModule)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    // Go-live guard: a signup store that isn't LIVE can't reach the routes
    // that contact customers or spend money. Legacy stores skip this.
    if (!isLegacyStoreId(brand)) {
      const live = resolveLiveOnlyRule(pathname, req.method);
      if (live && !(await isStoreLive(brand))) return storeNotLiveResponse(brand, live.capability, await getStoreStatus(brand));
    }
    return syncStore(NextResponse.next());
  }

  // Page routes.
  const relPath = pathname.slice(`/${brand}`.length) || "/";
  if (relPath === "/my-account") return syncStore(NextResponse.next()); // every user gets this regardless of role/modules

  const requiredModule = resolvePageModule(relPath);
  if (requiredModule === null) return syncStore(NextResponse.next()); // unmapped page path — let Next's own routing 404 it

  if (!hasModule(requiredModule as ModuleKey)) {
    const url = req.nextUrl.clone();
    url.pathname = firstAccessiblePath(brand, isAdmin, modules);
    return NextResponse.redirect(url);
  }
  return syncStore(NextResponse.next());
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Public customer-facing order-tracking page (track.zyvor.fashion) — no
  // dashboard auth, no store cookie. Must be checked before any auth logic.
  // Includes its static logo assets — public/ files aren't otherwise exempt
  // from the matcher below, so a plain <img src="/zyvor-logo.png"> would
  // 307-redirect to /login for an unauthenticated visitor without this.
  if (
    pathname === "/track" ||
    pathname.startsWith("/api/track") ||
    pathname === "/zyvor-logo.png" ||
    pathname === "/zyvor-logo-sm.png" ||
    pathname === "/towish-track" ||
    pathname.startsWith("/api/towish-track") ||
    pathname === "/towish-logo.png"
  ) {
    return NextResponse.next();
  }

  // track.zyvor.fashion's root IS the tracking page — it shares this Next.js
  // process/port with the dashboard (nginx just proxies host-agnostically),
  // so route by Host header rather than adding a subdomain-specific deploy.
  // track.towish.in follows the exact same pattern, to its own /towish-track
  // page — a separate brand, separate rewrite target, never touching Zyvor's.
  const host = req.headers.get("host") || "";
  if (host.startsWith("track.zyvor.fashion") && pathname === "/") {
    const url = req.nextUrl.clone();
    url.pathname = "/track";
    return NextResponse.rewrite(url);
  }
  if (host.startsWith("track.towish.in") && pathname === "/") {
    const url = req.nextUrl.clone();
    url.pathname = "/towish-track";
    return NextResponse.rewrite(url);
  }

  // Old per-brand login URLs (bookmarks, PWA start pages) → the unified page.
  if (pathname === "/zyvor-login" || pathname === "/towish-login") {
    return loginRedirect(req, pathname === "/zyvor-login" ? "zyvor" : "towish");
  }

  // Public auth pages (unified login, signup, email verification, password
  // reset). Their APIs live under /api/auth, outside the matcher.
  if (
    pathname === "/login" ||
    pathname === "/signup" ||
    pathname === "/verify-email" ||
    pathname === "/forgot-password" ||
    pathname === "/reset-password"
  ) {
    return NextResponse.next();
  }

  // Platform admin console (/admin, /api/admin): its own sessions, never a
  // store's. The routes re-check the user and role themselves.
  if (pathname === "/admin" || pathname.startsWith("/admin/") || pathname.startsWith("/api/admin/")) {
    if (pathname === "/admin/login" || pathname === "/admin/reset" || pathname === "/api/admin/login" || pathname === "/api/admin/reset") {
      return NextResponse.next();
    }
    if (await verifyPlatformToken(req.cookies.get(PLATFORM_COOKIE)?.value)) return NextResponse.next();
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const url = req.nextUrl.clone();
    url.pathname = "/admin/login";
    url.search = "";
    return NextResponse.redirect(url);
  }

  // Signup stores live in the platform DB; isStoreId()/isAuthBrand() below
  // only know them once the registry is loaded (cached 30 s).
  await loadStoreRegistry();

  // The store picker and its cookie-setter API are public and store-agnostic
  // — must be exempted before the zyvor branch below, or switching away from
  // zyvor (or picking a store for the first time) would incorrectly demand a
  // zyvor session just to call this.
  if (pathname === "/select-store" || pathname === "/api/store" || pathname === "/api/store/mine") {
    return NextResponse.next();
  }

  const cookieStore = req.cookies.get(STORE_COOKIE)?.value;

  // Route anything zyvor-bound through the new per-user system instead of
  // the shared-password one below — its own login page/API, its own session
  // cookie, live per-request module enforcement. This includes bare/legacy
  // paths ("/", "/pnl", …) when zyvor is the active store, so a zyvor user
  // hitting the plain app root never touches the old shared session at all.
  const seg1 = pathname.split("/")[1];
  const cookieBrand: AuthBrand | null = isAuthBrand(cookieStore) ? cookieStore : null;
  const perUserBrand: AuthBrand | null =
    isAuthBrand(seg1) ? seg1 :
    (pathname.startsWith("/api/zyvor-auth") || pathname.startsWith("/api/zyvor-users")) ? (cookieBrand ?? "zyvor") :
    cookieBrand && (pathname.startsWith("/api/") || pathname.startsWith("/content-automation/api") || !isStoreId(seg1)) ? cookieBrand :
    null;
  if (perUserBrand) {
    return handleBrandRequest(req, pathname, cookieStore, perUserBrand);
  }

  // Shared-password session: Shukham only (every other store is per-user).
  const token =
    req.cookies.get(COOKIE_NAME)?.value ??
    (Date.now() < LEGACY_COOKIE_UNTIL ? req.cookies.get(LEGACY_COOKIE_NAME)?.value : undefined);
  if (!token || !(await verifySessionToken(token))) {
    // No store chosen yet → start at the picker; otherwise go log in and land
    // back in the store they picked.
    if (isStoreId(cookieStore)) return loginRedirect(req, "shukham");
    const url = req.nextUrl.clone();
    url.pathname = "/select-store";
    return NextResponse.redirect(url);
  }

  // /{store}/... — the URL is the source of truth; keep the cookie (used by
  // all /api routes) in sync with it.
  if (isStoreId(seg1)) {
    if (cookieStore !== seg1) return withStoreCookie(NextResponse.next(), seg1);
    return NextResponse.next();
  }

  // APIs and the picker pass through (APIs resolve the store from the cookie).
  if (pathname === "/select-store" || pathname.startsWith("/api") || pathname.startsWith("/content-automation/api")) {
    return NextResponse.next();
  }

  // Root and legacy page paths (/pnl, /meta, …) → send into the active store,
  // or to the picker when none is selected yet.
  const url = req.nextUrl.clone();
  if (isStoreId(cookieStore)) {
    url.pathname = `/${cookieStore}${pathname === "/" ? "" : pathname}`;
  } else {
    url.pathname = "/select-store";
  }
  return NextResponse.redirect(url);
}
