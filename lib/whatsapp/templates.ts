import type { Trigger, WaButton, WaVar } from "./types";

// Default template definitions per trigger. These seed the per-store WaTemplate
// rows (editable in the Templates tab) and document the variable order used
// when resolving an event payload into body params. bodyText uses {{n}} tokens
// aligned with `variables[n-1]`.
//
// The `sample` values also drive the mock/preview rendering.
export interface TemplateDef {
  key: Trigger;
  title: string;
  category: "UTILITY" | "MARKETING";
  bodyText: string;
  footerText: string;
  variables: WaVar[];
  buttons: WaButton[];
}

const v = (index: number, name: string, example: string): WaVar => ({ index, name, example });

export const DEFAULT_TEMPLATES: TemplateDef[] = [
  {
    key: "order_confirmed",
    title: "Order confirmed",
    category: "UTILITY",
    bodyText:
      "Hi {{1}}, thank you for your order! 🎉\n\nYour order {{2}} for {{3}} has been confirmed and is being prepared.\n\nWe'll notify you here as soon as it ships.",
    footerText: "{{brand}}",
    variables: [v(1, "customer_name", "Priya"), v(2, "order_name", "#1024"), v(3, "order_total", "₹1,299")],
    buttons: [{ type: "URL", text: "View order", url: "https://{{domain}}/account" }],
  },
  {
    key: "cod_confirmation",
    title: "COD confirmation (RTO prevention)",
    category: "UTILITY",
    bodyText:
      "Hi {{1}}, we received your Cash-on-Delivery order {{2}} for {{3}}.\n\nPlease confirm so we can dispatch it right away. Tap *Confirm* to proceed or *Cancel* if you no longer want it.",
    footerText: "Reply to confirm your order",
    variables: [v(1, "customer_name", "Priya"), v(2, "order_name", "#1024"), v(3, "order_total", "₹1,299")],
    buttons: [
      { type: "QUICK_REPLY", text: "✅ Confirm order" },
      { type: "QUICK_REPLY", text: "❌ Cancel order" },
    ],
  },
  {
    key: "order_paid",
    title: "Payment received",
    category: "UTILITY",
    bodyText:
      "Hi {{1}}, we've received your payment of {{3}} for order {{2}}. ✅\n\nYour order is confirmed and being prepared for shipment.",
    footerText: "{{brand}}",
    variables: [v(1, "customer_name", "Priya"), v(2, "order_name", "#1024"), v(3, "order_total", "₹1,299")],
    buttons: [{ type: "URL", text: "View order", url: "https://{{domain}}/account" }],
  },
  {
    key: "order_cancelled",
    title: "Order cancelled",
    category: "UTILITY",
    bodyText:
      "Hi {{1}}, your order {{2}} has been cancelled.\n\nIf this wasn't you or you need help, just reply to this message and our team will assist.",
    footerText: "{{brand}}",
    variables: [v(1, "customer_name", "Priya"), v(2, "order_name", "#1024")],
    buttons: [],
  },
  {
    key: "order_shipped",
    title: "Order shipped (with tracking)",
    category: "UTILITY",
    bodyText:
      "Good news {{1}}! 📦\n\nYour order {{2}} has been shipped via {{3}}.\nTracking number: {{4}}\n\nTap below to track your shipment.",
    footerText: "{{brand}}",
    variables: [
      v(1, "customer_name", "Priya"),
      v(2, "order_name", "#1024"),
      v(3, "carrier", "Delhivery"),
      v(4, "tracking_number", "AWB123456789"),
    ],
    buttons: [{ type: "URL", text: "Track shipment", url: "{{tracking_url}}" }],
  },
  {
    key: "out_for_delivery",
    title: "Out for delivery",
    category: "UTILITY",
    bodyText:
      "Hi {{1}}, your order {{2}} is out for delivery today! 🚚\n\nPlease keep your phone reachable so the delivery partner can contact you.",
    footerText: "{{brand}}",
    variables: [v(1, "customer_name", "Priya"), v(2, "order_name", "#1024")],
    buttons: [{ type: "URL", text: "Track shipment", url: "{{tracking_url}}" }],
  },
  {
    key: "order_delivered",
    title: "Order delivered",
    category: "UTILITY",
    bodyText:
      "Hi {{1}}, your order {{2}} has been delivered. 🎁\n\nWe hope you love it! Reply here if anything's not right — we're happy to help.",
    footerText: "Thank you for shopping with {{brand}}",
    variables: [v(1, "customer_name", "Priya"), v(2, "order_name", "#1024")],
    buttons: [],
  },
  {
    key: "order_rto",
    title: "Delivery failed / returning",
    category: "UTILITY",
    bodyText:
      "Hi {{1}}, we couldn't deliver your order {{2}} and it's on its way back to us.\n\nWould you like us to re-attempt delivery? Reply *YES* and we'll arrange it.",
    footerText: "{{brand}}",
    variables: [v(1, "customer_name", "Priya"), v(2, "order_name", "#1024")],
    buttons: [],
  },
  {
    key: "abandoned_cart",
    title: "Abandoned cart recovery",
    category: "MARKETING",
    bodyText:
      "Hi {{1}}, you left {{2}} in your cart! 🛒\n\nComplete your order now and use code *{{3}}* for a special discount. Hurry, items sell fast!",
    footerText: "Reply STOP to opt out",
    variables: [
      v(1, "customer_name", "Priya"),
      v(2, "product_summary", "Brass Diya Set"),
      v(3, "discount_code", "COMEBACK10"),
    ],
    buttons: [{ type: "URL", text: "Complete order", url: "{{checkout_url}}" }],
  },
];

export const TEMPLATE_BY_KEY: Record<Trigger, TemplateDef> = Object.fromEntries(
  DEFAULT_TEMPLATES.map((t) => [t.key, t])
) as Record<Trigger, TemplateDef>;

// Which triggers are marketing (require opt-in + can be rate-limited) vs
// transactional utility (always allowed for order updates).
export function isMarketing(key: string): boolean {
  return TEMPLATE_BY_KEY[key as Trigger]?.category === "MARKETING";
}
