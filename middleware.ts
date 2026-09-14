import { NextRequest, NextResponse } from "next/server";
import { verifySessionToken, COOKIE_NAME } from "@/lib/auth";
import { STORE_COOKIE, isStoreId } from "@/lib/stores";
import { verifyZyvorSessionToken, ZYVOR_COOKIE_NAME, ADMIN_ONLY_MODULES, parseModules, type ModuleKey } from "@/lib/zyvorAuth";
import { resolvePageModule, resolveApiRule, PAGE_MODULE_MAP } from "@/lib/zyvorAccess";
import { getDb } from "@/lib/db";

// Runs the whole middleware on the Node.js runtime (not the default edge
// sandbox) specifically so the Zyvor branch below can hit Prisma directly —
// verified working in this self-hosted (PM2 `next start`, not Vercel edge)
// setup. jose's JWT verification used by both auth systems works fine under
// either runtime, so this doesn't affect towish/shukham at all.
export const config = {
  runtime: "nodejs",
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|manifest.json|sw.js|offline.html|icons/|api/auth|api/ingest|api/whatsapp/webhook|api/internal/ndr-auto-reply-cron|api/voice-agent).*)",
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

// ── Zyvor per-user auth + RBAC ───────────────────────────────────────────
// Fully separate from the shared-password system below: own cookie, own
// session verification, own live DB-backed module check on every request.
// Towish/Shukham never reach this function.

function firstAccessiblePath(isAdmin: boolean, modules: ModuleKey[]): string {
  if (isAdmin) return "/zyvor";
  const order: ModuleKey[] = ["today", "pnl", "meta", "shipping", "inventory", "expenses", "content", "prompt", "whatsapp"];
  const hit = order.find((m) => modules.includes(m));
  if (!hit) return "/zyvor/my-account";
  const seg = Object.entries(PAGE_MODULE_MAP).find(([, v]) => v === hit)?.[0] ?? "/";
  return `/zyvor${seg === "/" ? "" : seg}`;
}

async function handleZyvorRequest(req: NextRequest, pathname: string, cookieStore: string | undefined): Promise<NextResponse> {
  // Public within Zyvor's own system — reachable with no session at all.
  // OTP request/verify happen BEFORE a session exists (that's the point),
  // same as password login.
  if (
    pathname === "/zyvor-login" ||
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
  if (!isApi && pathname.split("/")[1] !== "zyvor") {
    const url = req.nextUrl.clone();
    url.pathname = `/zyvor${pathname === "/" ? "" : pathname}`;
    return NextResponse.redirect(url);
  }

  const token = req.cookies.get(ZYVOR_COOKIE_NAME)?.value;
  const session = token ? await verifyZyvorSessionToken(token) : null;

  if (!session) {
    if (isApi) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const url = req.nextUrl.clone();
    url.pathname = "/zyvor-login";
    return NextResponse.redirect(url);
  }

  // Live lookup, not trust-the-token: an admin disabling a user or changing
  // their modules takes effect on this user's very next request.
  const db = getDb("zyvor");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const user = await (db as any).zyvorUser.findUnique({ where: { id: session.sub } });
  if (!user || user.status !== "active") {
    if (isApi) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const url = req.nextUrl.clone();
    url.pathname = "/zyvor-login";
    const res = NextResponse.redirect(url);
    res.cookies.delete(ZYVOR_COOKIE_NAME);
    return res;
  }

  const isAdmin = user.role === "admin";
  const modules = parseModules(user.modules);
  const hasModule = (m: ModuleKey): boolean => {
    if (isAdmin) return true; // admins bypass the stored list entirely, incl. settings/system-users
    if (ADMIN_ONLY_MODULES.has(m)) return false; // employees can never reach these no matter what's stored
    return modules.includes(m);
  };

  const syncStore = (res: NextResponse) => (cookieStore === "zyvor" ? res : withStoreCookie(res, "zyvor"));

  if (isApi) {
    const rule = resolveApiRule(pathname);
    if (!rule) return NextResponse.json({ error: "Not found" }, { status: 404 }); // fail closed on unmapped paths
    if (rule.anyAuthenticated) return syncStore(NextResponse.next());
    if (!rule.modules.some(hasModule)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    return syncStore(NextResponse.next());
  }

  // Page routes.
  const relPath = pathname.slice("/zyvor".length) || "/";
  if (relPath === "/my-account") return syncStore(NextResponse.next()); // every user gets this regardless of role/modules

  const requiredModule = resolvePageModule(relPath);
  if (requiredModule === null) return syncStore(NextResponse.next()); // unmapped page path — let Next's own routing 404 it

  if (!hasModule(requiredModule as ModuleKey)) {
    const url = req.nextUrl.clone();
    url.pathname = firstAccessiblePath(isAdmin, modules);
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

  if (pathname === "/login") return NextResponse.next();

  // The store picker and its cookie-setter API are public and store-agnostic
  // — must be exempted before the zyvor branch below, or switching away from
  // zyvor (or picking a store for the first time) would incorrectly demand a
  // zyvor session just to call this.
  if (pathname === "/select-store" || pathname === "/api/store") {
    return NextResponse.next();
  }

  const cookieStore = req.cookies.get(STORE_COOKIE)?.value;

  // Route anything zyvor-bound through the new per-user system instead of
  // the shared-password one below — its own login page/API, its own session
  // cookie, live per-request module enforcement. This includes bare/legacy
  // paths ("/", "/pnl", …) when zyvor is the active store, so a zyvor user
  // hitting the plain app root never touches the old shared session at all.
  const seg1 = pathname.split("/")[1];
  const isZyvorBound =
    seg1 === "zyvor" ||
    pathname === "/zyvor-login" ||
    pathname.startsWith("/api/zyvor-auth") ||
    pathname.startsWith("/api/zyvor-users") ||
    (pathname.startsWith("/api/") && cookieStore === "zyvor") ||
    (pathname.startsWith("/content-automation/api") && cookieStore === "zyvor") ||
    (!isStoreId(seg1) && cookieStore === "zyvor");
  if (isZyvorBound) {
    return handleZyvorRequest(req, pathname, cookieStore);
  }

  const token = req.cookies.get(COOKIE_NAME)?.value;
  if (!token || !(await verifySessionToken(token))) {
    const url = req.nextUrl.clone();
    // No store chosen yet → start at the picker; otherwise go log in and land
    // back in the store they picked.
    url.pathname = isStoreId(cookieStore) ? "/login" : "/select-store";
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
