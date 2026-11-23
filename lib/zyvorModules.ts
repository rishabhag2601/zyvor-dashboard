// Pure, dependency-free module-access constants — split out of lib/zyvorAuth.ts
// so client components ("use client" pages like System Users / Sidebar) can
// import the module list without pulling bcrypt/jose into the client bundle.
export type ModuleKey =
  | "today" | "pnl" | "meta" | "analytics" | "shipping" | "inventory" | "expenses"
  | "content" | "prompt" | "whatsapp" | "settings" | "system-users" | "ai-calling" | "support" | "ai-agents" | "diagnosis";

export const ALL_MODULES: { key: ModuleKey; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "pnl", label: "P&L" },
  { key: "meta", label: "Meta Ads" },
  { key: "analytics", label: "Analytics" },
  { key: "diagnosis", label: "Diagnosis" },
  { key: "support", label: "Customer Support" },
  { key: "shipping", label: "Shipping" },
  { key: "inventory", label: "Inventory" },
  { key: "expenses", label: "Expenses" },
  { key: "content", label: "Content" },
  { key: "prompt", label: "Notes" },
  { key: "whatsapp", label: "WhatsApp" },
  { key: "ai-calling", label: "AI Calling" },
  { key: "ai-agents", label: "AI Agents" },
  { key: "settings", label: "Settings" },
  { key: "system-users", label: "System Users" },
];

// Settings holds live API credentials; System Users controls everyone's
// access; AI Calling places real outbound phone calls and can auto-cancel
// real orders (see CLAUDE.md's AI Calling section) — all three must be
// unreachable by non-admins regardless of what's ticked in their stored
// modules list — enforcement checks role, not the list, for these (see
// lib/zyvorAccess.ts / middleware.ts). Never offered as a checkbox for an
// employee in the System Users UI either.
export const ADMIN_ONLY_MODULES = new Set<ModuleKey>(["settings", "system-users", "ai-calling"]);

// Signup stores: modules shown locked in the menu until the store goes LIVE,
// on top of the ones the store doesn't have at all (disabledModules()). Both
// open the /locked preview page instead of the module.
export const ONBOARDING_LOCKED_MODULES = new Set<ModuleKey>(["meta", "whatsapp"]);

// One line per module for the /locked preview page.
export const MODULE_BLURBS: Partial<Record<ModuleKey, string>> = {
  meta: "Meta Ads spend, ROAS and creatives next to your real profit.",
  content: "Store automations: product content and images for your Shopify store.",
  whatsapp: "WhatsApp order updates, COD confirmation and abandoned cart recovery.",
  support: "AI support agent for your inbox, ad comments and Instagram DMs.",
  "ai-calling": "Voice agents that confirm COD orders and rescue failed deliveries.",
  "ai-agents": "A live view of every AI agent working on your store.",
};

export const EMPLOYEE_ASSIGNABLE_MODULES = ALL_MODULES.filter((m) => !ADMIN_ONLY_MODULES.has(m.key));

export const DEFAULT_EMPLOYEE_MODULES: ModuleKey[] = ["shipping", "expenses", "inventory", "content", "prompt"];

export function defaultModulesForRole(role: "admin" | "employee"): ModuleKey[] {
  return role === "admin" ? ALL_MODULES.map((m) => m.key) : [...DEFAULT_EMPLOYEE_MODULES];
}

export function parseModules(json: string): ModuleKey[] {
  try {
    const arr = JSON.parse(json);
    if (!Array.isArray(arr)) return [];
    return arr.filter((k): k is ModuleKey => ALL_MODULES.some((m) => m.key === k));
  } catch {
    return [];
  }
}

export function serializeModules(modules: ModuleKey[]): string {
  const valid = modules.filter((k) => ALL_MODULES.some((m) => m.key === k));
  return JSON.stringify([...new Set(valid)]);
}
