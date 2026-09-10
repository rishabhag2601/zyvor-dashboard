// track.zyvor.fashion's root is served via a middleware rewrite to /track —
// invisible to the browser, so client-side usePathname() (which reflects the
// actual URL bar, not the rewritten target) still reports "/" after
// hydration. Checking the hostname too keeps dashboard chrome (Sidebar,
// ChatBot, MainFrame) hidden on the public tracking page post-hydration.
export function isTrackHost(): boolean {
  if (typeof window === "undefined") return false;
  return window.location.hostname === "track.zyvor.fashion";
}
