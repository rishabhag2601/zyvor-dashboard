// Website platform a signup store sells on. Client-safe: the signup page
// draws the picker from it, lib/provisioning.ts validates against it.
export const WEBSITE_PLATFORMS = [
  { value: "shopify", label: "Shopify" },
  { value: "woocommerce", label: "WooCommerce" },
  { value: "custom", label: "Own website" },
  { value: "other", label: "Other" },
] as const;

export type WebsitePlatform = (typeof WEBSITE_PLATFORMS)[number]["value"];

export function platformLabel(v: string | null | undefined): string {
  return WEBSITE_PLATFORMS.find((p) => p.value === v)?.label ?? "Not given";
}
