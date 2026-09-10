"use client";
import { useEffect } from "react";

// Registered prod-only: hot reload + the dev server's own cache invalidation
// don't play well with a service worker's cache, so we skip it in dev.
export default function PwaRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }, []);
  return null;
}
