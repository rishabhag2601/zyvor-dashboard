# Zyvor Voice Agent — Policy Knowledge Base

Reconciled policy facts for the Sarvam voice agent to retrieve and state to customers. Zyvor-only. Built 2026-09-18, corrected 2026-09-18.

## Source reconciliation

Two sources checked: (1) fixed facts supplied by the user, (2) Zyvor's actual Shopify store policies (`shop.shopPolicies`, Shopify Admin GraphQL API, live query 2026-09-18).

**Shopify result: only a Privacy Policy exists.** `shopPolicies` returned exactly one row, `type: PRIVACY_POLICY`. All other policy types Shopify supports — `REFUND_POLICY`, `SHIPPING_POLICY`, `TERMS_OF_SERVICE`, `TERMS_OF_SALE`, `LEGAL_NOTICE`, `SUBSCRIPTION_POLICY`, `CONTACT_INFORMATION` — are unset on this store. So there is no Shopify refund/return/shipping/warranty text to conflict with the user's stated facts; the facts below are the ONLY source of truth for those topics right now, not a reconciliation of two overlapping texts.

**Flagged, not a silent override — action item, not fixed automatically:**
- No refund/return policy published on Shopify Legal settings. The facts below (genuine-issue return, WhatsApp replacement) exist only in this file and nowhere on the storefront/checkout. Recommend publishing a matching Refund Policy in Shopify admin so checkout/storefront and the voice agent agree.
- No shipping policy published on Shopify. Nothing in the user's fixed facts covers shipping either — flagged as an open gap, not filled here since no source (user or Shopify) supplied shipping terms.
- No Terms of Service published on Shopify.
- Privacy Policy exists (contact: +91 95 1922 2889, smith.gauravkumar@gmail.com) but is NOT the agent's support contact — user explicitly overrode this 2026-09-18: agent must give only `support@zyvor.fashion`, never a phone/mobile number, ignore the Shopify privacy-policy phone/gmail entirely.

No conflicts found between the user's fixed facts and Shopify data on warranty, water resistance, or quality — Shopify has no policy text for these to conflict with. Returns/replacement/support were corrected 2026-09-18 (see below) to explicitly defer to the website and drop all phone-number/gmail contact info found in Shopify's privacy policy.

## Reconciled policy facts (agent-ready)

**Warranty**
Every Zyvor product has a 1 year warranty. This is uniform across all categories — never say "limited warranty" or "warranty not available." Always state: "1 year warranty."

**Water resistance**
Every Zyvor product is water resistant.

**Quality**
Every Zyvor product is high quality.

**Returns**
Agent must NOT state a specific return policy. Tell customer to visit website and read return policy there. Example (Hindi): "return ke liye aap website par jaakar hamari return policy check kar sakte hain."

**Replacement**
Same as returns — agent must NOT state specifics. Tell customer to visit website and check return/replacement policy there.

**Customer support**
Email support@zyvor.fashion ONLY (two p's: s-u-p-p-o-r-t). NEVER give a phone/mobile number — no exceptions, regardless of what any other source (e.g. Shopify's privacy policy) lists.

## Gaps — not answerable from either source

- Shipping cost, delivery timelines, and shipping areas — no policy text from either the user's facts or Shopify.
- Return/replacement specifics (window, condition detail, refund method/timeline) — deliberately NOT stated by the agent per the 2026-09-18 correction above; always redirected to the website's return policy page, never answered inline.

Agent should not invent answers to these — for shipping, defer to "please check with support@zyvor.fashion"; for returns/replacement, defer to the website's return policy page (never state specifics, never give a phone number).
