// Which store has which store-specific feature. Client-safe (pages and the
// sidebar call it synchronously). Replaces scattered `store === "zyvor"`
// checks in pages and nav with one table; behaviour for the three legacy
// stores is exactly what those checks did.
//
// Signup stores get the per-user login and its account pages only. The rest
// is bound to Zyvor's own engines (one voice agent and phone number, one
// OpenAI account, one support mailbox, one Meta app, see CLAUDE.md), so it
// stays Zyvor-only until those are made per-store.
import { isLegacyStoreId, type LegacyStoreId } from "./stores";

export type StoreFeature =
  | "per-user-auth" // own logins + module permissions (lib/zyvorAuth.ts)
  | "account-pages" // My Account + System Users pages
  | "ai-calling"
  | "ai-agents"
  | "ig-dms"
  | "support-learning"
  | "x-conversions"
  | "inventory-alerts"
  | "chatbot"; // dashboard assistant on the paid Anthropic API

const LEGACY_FEATURES: Record<LegacyStoreId, ReadonlySet<StoreFeature>> = {
  zyvor: new Set<StoreFeature>(["per-user-auth", "account-pages", "ai-calling", "ai-agents", "ig-dms", "support-learning", "x-conversions", "inventory-alerts", "chatbot"]),
  towish: new Set<StoreFeature>(["per-user-auth", "chatbot"]),
  shukham: new Set<StoreFeature>(["chatbot"]),
};

const SIGNUP_STORE_FEATURES: ReadonlySet<StoreFeature> = new Set<StoreFeature>(["per-user-auth", "account-pages"]);

export function storeHas(store: string | null | undefined, feature: StoreFeature): boolean {
  if (!store) return false;
  return (isLegacyStoreId(store) ? LEGACY_FEATURES[store] : SIGNUP_STORE_FEATURES).has(feature);
}
