import type { ModuleKey } from "./zyvorModules";

// Modules a brand doesn't have at all — refused even for admins.
// Towish: no AI calling (orders are prepaid / partly paid, all confirmed),
// and so no AI agents page either (every agent is Zyvor-only).
// Signup stores (2026-11): everything wired to Zyvor's own accounts — the
// voice agent, AI agents, the support mailbox and its AI agents, and the
// Content module's paid image/AI backends (see lib/storeFeatures.ts).
const BRAND_DISABLED_MODULES: Record<string, ReadonlySet<ModuleKey>> = {
  zyvor: new Set(),
  towish: new Set<ModuleKey>(["ai-calling", "ai-agents"]),
};
const SIGNUP_STORE_DISABLED_MODULES: ReadonlySet<ModuleKey> = new Set<ModuleKey>(["ai-calling", "ai-agents", "support", "content"]);

export function disabledModules(brand: string): ReadonlySet<ModuleKey> {
  return BRAND_DISABLED_MODULES[brand] ?? SIGNUP_STORE_DISABLED_MODULES;
}

// Maps a page path (relative to /zyvor, e.g. pathname.slice("/zyvor".length))
// to the module key that gates it. "/my-account" is deliberately absent —
// every authenticated user gets it regardless of role/modules, checked
// specially in middleware, not through this table.
export const PAGE_MODULE_MAP: Record<string, ModuleKey> = {
  "/": "today",
  "/pnl": "pnl",
  "/meta": "meta",
  "/analytics": "analytics", // product sales speed (2026-09-25)
  "/diagnosis": "diagnosis", // one product's profit, RTO, payment mix and trend (2026-10-22)
  "/support": "support", // Customer Support: email inbox + AI reply drafts; its Ad Comments tab still needs "meta" (API rule below)
  "/comments": "meta", // old Ad Comments URL, now redirects to /support?tab=comments
  "/inventory": "inventory",
  "/shipping": "shipping",
  "/expenses": "expenses",
  "/automation-shopify": "content",
  "/content-automation": "content", // pre-rebuild alt route to the same feature, not linked from nav but still a real page — gate it too
  "/whatsapp": "whatsapp",
  "/prompt": "prompt",
  "/settings": "settings",
  "/system-users": "system-users",
  "/ai-calling": "ai-calling",
  "/ai-agents": "ai-agents", // live view of the AI agents (read-only, Zyvor only)
};

type ApiRule =
  | { prefix: string; modules: ModuleKey[]; anyAuthenticated?: false }
  | { prefix: string; anyAuthenticated: true };

// Checked in order, first match wins — so list more specific prefixes before
// their broader parents (e.g. shopify/sales-analytics before plain shopify).
// Built from an explicit audit of every page under app/[store] and what API
// paths it actually fetches (see project_zyvor_system_users memory) — not a
// guess. Anything NOT matched here is denied by default for a zyvor session
// (fail closed), see lib/zyvorAccess.ts's resolveApiRule + middleware.ts.
export const API_RULES: ApiRule[] = [
  // Low-sensitivity, cross-module utility reads — no secrets in the payload.
  { prefix: "/api/status", anyAuthenticated: true },
  { prefix: "/api/store", anyAuthenticated: true },
  { prefix: "/api/chat", anyAuthenticated: true },
  // Zyvor's own auth endpoints — /login is handled as a public path before
  // this table is even consulted; /me, /logout, /change-password just need
  // *a* valid session, not a specific module.
  { prefix: "/api/zyvor-auth", anyAuthenticated: true },
  // Setup checklist of a signup store (connect routes check admin themselves).
  { prefix: "/api/onboarding", anyAuthenticated: true },

  // Admin-only surfaces.
  { prefix: "/api/zyvor-users", modules: ["system-users"] },
  // Places real outbound phone calls and can auto-cancel real orders — see
  // CLAUDE.md's AI Calling section. Admin-only (lib/zyvorModules.ts's
  // ADMIN_ONLY_MODULES), same enforcement pattern as settings/system-users.
  { prefix: "/api/ai-calling", modules: ["ai-calling"] },
  { prefix: "/api/ai-agents", modules: ["ai-agents"] },
  // Non-secret config subset (rent/AI-cost/target settings) that Today + P&L
  // need — must be listed before the general /api/settings rule below since
  // resolveApiRule takes the first prefix match.
  { prefix: "/api/settings/public", modules: ["today", "pnl", "settings"] },
  { prefix: "/api/settings", modules: ["settings"] },
  { prefix: "/api/shopify/callback", modules: ["settings"] },
  { prefix: "/api/shopify/install", modules: ["settings"] },

  // Shopify data reads, split by which page(s) actually call them.
  { prefix: "/api/shopify/sales-analytics", modules: ["pnl"] },
  { prefix: "/api/shopify/orders", modules: ["today", "pnl"] },
  { prefix: "/api/shopify", modules: ["today", "pnl"] },

  // Meta.
  { prefix: "/api/sync/meta-creatives", modules: ["meta"] },
  { prefix: "/api/sync/meta", modules: ["today", "meta"] },
  { prefix: "/api/meta", modules: ["today", "meta"] },
  { prefix: "/api/analytics", modules: ["analytics"] },
  { prefix: "/api/diagnosis", modules: ["diagnosis"] },
  { prefix: "/api/ad-comments", modules: ["meta"] },
  // Customer Support email: reads customer mail, sends approved replies.
  { prefix: "/api/support", modules: ["support"] },

  // Cost/price data feeds Today + P&L + Settings.
  { prefix: "/api/product-costs", modules: ["today", "pnl", "settings"] },
  // Answered AI call counts for the P&L / Analytics "AI Calls" cost line.
  { prefix: "/api/pnl", modules: ["pnl", "analytics"] },
  { prefix: "/api/product-prices", modules: ["today", "pnl", "settings"] },

  { prefix: "/api/refresh", modules: ["today"] },
  { prefix: "/api/bank", modules: ["pnl", "expenses"] },
  { prefix: "/api/expenses", modules: ["expenses"] },
  { prefix: "/api/inventory", modules: ["inventory"] },
  { prefix: "/api/shipmozo", modules: ["shipping"] },
  { prefix: "/api/bigship", modules: ["shipping"] },
  { prefix: "/api/whatsapp", modules: ["whatsapp"] },
  // Staff-facing to-do queue for the voice-agent's manual WhatsApp shares —
  // deliberately named to NOT start with "api/voice-agent" (middleware.ts's
  // matcher excludes that whole prefix from session auth for the Sarvam
  // secret-gated tool routes; this one must stay session-gated).
  { prefix: "/api/pending-shares", modules: ["whatsapp"] },
  { prefix: "/api/prompt", modules: ["prompt"] },
  { prefix: "/api/worknotes", modules: ["prompt"] },
  { prefix: "/content-automation/api", modules: ["content"] },
];

export function resolvePageModule(relPath: string): ModuleKey | "my-account" | null {
  if (relPath === "/my-account") return "my-account";
  return PAGE_MODULE_MAP[relPath] ?? null;
}

export function resolveApiRule(pathname: string): ApiRule | null {
  for (const rule of API_RULES) {
    if (pathname === rule.prefix || pathname.startsWith(`${rule.prefix}/`) || pathname.startsWith(`${rule.prefix}?`)) {
      return rule;
    }
  }
  return null;
}

// ── Go-live guard (2026-11, see lib/storeStatus.ts) ─────────────────────
// API routes that contact customers or spend money. For a store that is not
// LIVE, middleware answers these with 403 { code: "STORE_NOT_LIVE" } before
// the route runs; the browser-side guard (StoreProvider) uses the same list
// to stop the request and say why. `methods` defaults to every method except
// GET. The senders behind them also call assertStoreLive() themselves.
// A new money- or customer-facing route must be added here.
export interface LiveOnlyRule {
  prefix: string;
  capability: string;
  methods?: string[];
}

export const LIVE_ONLY_API_RULES: LiveOnlyRule[] = [
  { prefix: "/api/ai-calling", capability: "ai_call" },
  { prefix: "/api/shipmozo/ndr/ai-call", capability: "ai_call" },
  { prefix: "/api/shipmozo/assign-courier", capability: "courier_booking" },
  { prefix: "/api/shipmozo/auto-assign-order", capability: "courier_booking" },
  { prefix: "/api/shipmozo/push-order", capability: "courier_booking" },
  { prefix: "/api/shipmozo/push-return-order", capability: "courier_booking" },
  { prefix: "/api/shipmozo/order-management/bulk-assign-courier", capability: "courier_booking" },
  { prefix: "/api/shipmozo/order-management/manifest", capability: "pickup" },
  { prefix: "/api/shipmozo/order-management/manifest-bulk", capability: "pickup" },
  { prefix: "/api/shipmozo/schedule-pickup", capability: "pickup" },
  { prefix: "/api/shipmozo/cancel-order", capability: "order_cancel" },
  { prefix: "/api/shipmozo/shipments/cancel", capability: "order_cancel" },
  { prefix: "/api/shipmozo/ndr/reattempt", capability: "courier_booking" },
  { prefix: "/api/shipmozo/ndr/rto", capability: "courier_booking" },
  { prefix: "/api/shipmozo/ndr/ticket", capability: "courier_booking" },
  { prefix: "/api/shipmozo/ndr/auto-reply/run", capability: "automation" },
  { prefix: "/api/bigship/shipments", capability: "courier_booking" },
  { prefix: "/api/whatsapp/test-send", capability: "whatsapp_send" },
  { prefix: "/api/whatsapp/campaigns/send", capability: "whatsapp_send" },
  { prefix: "/api/support/email/drafts", capability: "customer_email", methods: ["POST"] },
  { prefix: "/api/support/ig-dm", capability: "social_reply", methods: ["POST"] },
  { prefix: "/api/ad-comments", capability: "social_reply", methods: ["POST", "DELETE"] },
  { prefix: "/api/ai-agents", capability: "ai_agent" },
  { prefix: "/api/inventory", capability: "shopify_write", methods: ["PUT", "POST", "DELETE"] },
];

// Paths under a live-only prefix that only read or only change our own
// records, so they stay open in SETUP.
const LIVE_ONLY_EXCEPTIONS: { prefix: string; methods?: string[] }[] = [
  { prefix: "/api/ad-comments/sync" }, // pulls comments from Meta
  { prefix: "/api/ad-comments/settings" },
  { prefix: "/api/ad-comments/learning" },
  { prefix: "/api/support/ig-dm/sync" },
  { prefix: "/api/support/ig-dm/learning" },
  { prefix: "/api/ai-calling/settings" },
];

const prefixMatch = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

// Per-item actions that never leave our DB (or only translate for staff).
const LIVE_ONLY_EXCEPTION_SUFFIXES = ["/dismiss", "/translate", "/override", "/history"];

export function resolveLiveOnlyRule(pathname: string, method: string): LiveOnlyRule | null {
  const m = method.toUpperCase();
  if (LIVE_ONLY_EXCEPTION_SUFFIXES.some((s) => pathname.endsWith(s))) return null;
  for (const ex of LIVE_ONLY_EXCEPTIONS) {
    if (prefixMatch(pathname, ex.prefix) && (!ex.methods || ex.methods.includes(m))) return null;
  }
  for (const r of LIVE_ONLY_API_RULES) {
    if (!prefixMatch(pathname, r.prefix)) continue;
    if (r.methods ? r.methods.includes(m) : m !== "GET" && m !== "HEAD") return r;
  }
  return null;
}
