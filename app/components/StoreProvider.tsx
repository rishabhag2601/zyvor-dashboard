"use client";
import { createContext, useContext, useEffect } from "react";
import { addStore, type StoreInfo } from "@/lib/stores";
import { connectWhat } from "@/lib/platforms";
import { resolveLiveOnlyRule } from "@/lib/zyvorAccess";

// Hands the current store's registry entry (from the platform DB, loaded in
// app/[store]/layout.tsx) to client components, so isStoreId() /
// getClientStore() / storeInfo() also know signup stores in the browser.
//
// For a store that is not LIVE it also applies the go-live guard in the
// browser (the server refuses these calls anyway, see lib/storeStatus.ts):
//  - buttons marked data-live-only stay visible but are disabled, with the
//    tooltip "Available after your store goes live" (styles in globals.css);
//  - any request to a live-only API route (LIVE_ONLY_API_RULES) is answered
//    locally with the same 403 the server would send, and a short notice is
//    shown, so pages without marked buttons still say why nothing happened.
const StoreContext = createContext<StoreInfo | null>(null);

export const LIVE_ONLY_TOOLTIP = "Available after your store goes live";

export function StoreProvider({ store, children }: { store: StoreInfo; children: React.ReactNode }) {
  // Browser only: on the server this module's registry is the real one,
  // kept by lib/storeRegistry.ts.
  if (typeof window !== "undefined") addStore(store);
  const live = (store.status ?? "LIVE") === "LIVE";

  useEffect(() => {
    if (live) return;
    document.documentElement.dataset.storeSetup = "true";

    const mark = () => {
      document.querySelectorAll<HTMLElement>("[data-live-only]").forEach((el) => {
        if (el.dataset.liveOnlyMarked) return;
        el.dataset.liveOnlyMarked = "true";
        el.setAttribute("title", LIVE_ONLY_TOOLTIP);
        el.setAttribute("aria-disabled", "true");
      });
    };
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(document.body, { childList: true, subtree: true });

    const block = (e: Event) => {
      const el = (e.target as HTMLElement | null)?.closest?.("[data-live-only]");
      if (!el) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      showNotice();
    };
    document.addEventListener("click", block, true);

    const origFetch = window.fetch;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.href);
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      const rule = url.origin === window.location.origin ? resolveLiveOnlyRule(url.pathname, method) : null;
      if (rule) {
        showNotice();
        return new Response(JSON.stringify({ error: LIVE_ONLY_TOOLTIP, code: "STORE_NOT_LIVE", capability: rule.capability }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        });
      }
      return origFetch(input, init);
    };

    return () => {
      observer.disconnect();
      document.removeEventListener("click", block, true);
      window.fetch = origFetch;
      delete document.documentElement.dataset.storeSetup;
    };
  }, [live]);

  return (
    <StoreContext.Provider value={store}>
      {!live && <SetupModeBanner status={store.status ?? "SETUP"} platform={store.platform} />}
      {children}
    </StoreContext.Provider>
  );
}

export function useStore(): StoreInfo | null {
  return useContext(StoreContext);
}

export function useStoreLive(): boolean {
  return (useContext(StoreContext)?.status ?? "LIVE") === "LIVE";
}

function SetupModeBanner({ status, platform }: { status: string; platform?: string }) {
  const paused = status === "PAUSED";
  return (
    <div role="status" className="setup-mode-banner">
      <b>{paused ? "PAUSED" : "SETUP MODE"}</b>
      <span>
        {paused
          ? "This store is paused. Calls, WhatsApp, courier bookings and automations are off until your onboarding manager resumes it."
          : `Explore the dashboard and connect ${connectWhat(platform)}. Calls, WhatsApp, courier bookings and automations switch on when your store goes live.`}
      </span>
    </div>
  );
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined;
function showNotice() {
  let el = document.getElementById("live-only-notice");
  if (!el) {
    el = document.createElement("div");
    el.id = "live-only-notice";
    el.setAttribute("role", "alert");
    el.className = "live-only-notice";
    el.textContent = LIVE_ONLY_TOOLTIP;
    document.body.appendChild(el);
  }
  el.style.display = "block";
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    if (el) el.style.display = "none";
  }, 3500);
}
