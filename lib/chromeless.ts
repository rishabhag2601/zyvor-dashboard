// Pages drawn without the dashboard sidebar and its 248px offset: public auth
// pages and the platform admin console (which has its own nav).
const CHROMELESS_PATHS = new Set(["/login", "/signup", "/verify-email", "/forgot-password", "/reset-password"]);

export function isChromelessPath(pathname: string): boolean {
  return CHROMELESS_PATHS.has(pathname) || pathname === "/admin" || pathname.startsWith("/admin/");
}
