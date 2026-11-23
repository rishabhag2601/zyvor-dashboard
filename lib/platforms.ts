// Website platform a signup store sells on. Client-safe: the signup page
// draws the picker from it, lib/provisioning.ts validates against it, and the
// setup checklist, banners and sync pick the store connection by it.
//   connect "self": the client connects it from the checklist (we have a
//                   connector in lib/integrations.ts);
//   connect "call": no connector, the onboarding manager sets it up on the
//                   call and ticks the step in the admin console.
export const WEBSITE_PLATFORMS = [
  { value: "shopify", label: "Shopify", connect: "self", stepLabel: "Connect Shopify", doneLabel: "Shopify connected" },
  { value: "woocommerce", label: "WooCommerce", connect: "self", stepLabel: "Connect WooCommerce", doneLabel: "WooCommerce connected" },
  { value: "custom", label: "Own website", connect: "call", stepLabel: "Connect your website", doneLabel: "Website connected" },
  { value: "other", label: "Other", connect: "call", stepLabel: "Connect your store platform", doneLabel: "Store connected" },
] as const;

export type WebsitePlatform = (typeof WEBSITE_PLATFORMS)[number]["value"];
export type PlatformInfo = (typeof WEBSITE_PLATFORMS)[number];

// Stores made before the picker existed have no platform: they signed up
// for Shopify.
export function platformInfo(v: string | null | undefined): PlatformInfo {
  return WEBSITE_PLATFORMS.find((p) => p.value === v) ?? WEBSITE_PLATFORMS[0];
}

export function platformLabel(v: string | null | undefined): string {
  return WEBSITE_PLATFORMS.find((p) => p.value === v)?.label ?? "Not given";
}

// "Shopify and Meta Ads" / "Meta Ads" (call-connected sites), for the
// "connect ..." texts.
export function connectWhat(v: string | null | undefined): string {
  const p = platformInfo(v);
  return p.connect === "self" ? `${p.label} and Meta Ads` : "Meta Ads";
}
