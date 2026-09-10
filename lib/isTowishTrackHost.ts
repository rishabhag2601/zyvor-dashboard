// track.towish.in's root is served via a middleware rewrite to /towish-track
// — invisible to the browser, so client-side usePathname() (which reflects
// the actual URL bar, not the rewritten target) still reports "/" after
// hydration. Checking the hostname too keeps dashboard chrome (Sidebar,
// ChatBot, MainFrame) hidden on the public tracking page post-hydration.
// Standalone sibling of lib/isTrackHost.ts (Zyvor's) — different hostname,
// never shared, so a change to one host's check can't affect the other.
export function isTowishTrackHost(): boolean {
  if (typeof window === "undefined") return false;
  return window.location.hostname === "track.towish.in";
}
