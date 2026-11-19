"use client";
import { usePathname } from "next/navigation";
import { isTrackHost } from "@/lib/isTrackHost";
import { isTowishTrackHost } from "@/lib/isTowishTrackHost";
import { isChromelessPath } from "@/lib/chromeless";

// The public customer-facing tracking pages (/track for Zyvor at
// track.zyvor.fashion, /towish-track for Towish at track.towish.in) render
// full-bleed with no dashboard chrome — everything else keeps the
// sidebar-offset layout. isTrackHost()/isTowishTrackHost() cover the
// post-hydration case where the rewritten host's browser URL still reads "/".
export default function MainFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isPublicTrack = pathname === "/track" || isTrackHost();
  const isPublicTowishTrack = pathname === "/towish-track" || isTowishTrackHost();
  // Sidebar already returns null on /zyvor-login, but this component didn't
  // know that and still reserved its 240px marginLeft below — leaving that
  // gap showing the body's own light background beside the login card. Only
  // this one path is special-cased (not /login or /select-store, out of
  // scope here) to keep the blast radius to exactly the Zyvor login redesign.
  const isZyvorLogin = pathname === "/zyvor-login" || pathname === "/towish-login";
  // Auth pages and the admin console draw their own full-page background.
  if (isChromelessPath(pathname)) return <main style={{ flex: 1, width: "100%", minHeight: "100vh" }}>{children}</main>;

  if (isPublicTrack || isPublicTowishTrack || isZyvorLogin) {
    // body (app/layout.tsx) is display:flex — without flex:1/width, a flex
    // item shrinks to its content's width, leaving the dashboard's light
    // background exposed beside it on wide viewports (seen live on desktop).
    return <main style={{ flex: 1, width: "100%", minHeight: "100vh", background: isPublicTowishTrack ? "#FFFBF7" : "#000000" }}>{children}</main>;
  }

  // First URL segment is the store on dashboard routes (/zyvor/...). The
  // Zyvor "Forged" theme in globals.css keys on this attribute, so it only
  // applies to Zyvor pages. Rendered on the server too, so no flash.
  const store = pathname.split("/")[1] || undefined;
  return (
    <main
      data-store={store}
      style={{
        flex: 1,
        marginLeft: "248px",
        minHeight: "100vh",
        overflowX: "hidden",
      }}
      className="main-content"
    >
      {children}
    </main>
  );
}
