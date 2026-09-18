# Zyvor Voice Agent — Policy Knowledge Base

Reconciled policy facts for the Sarvam voice agent to retrieve and state to customers. Zyvor-only. Built 2026-09-18.

## Source reconciliation

Two sources checked: (1) fixed facts supplied by the user, (2) Zyvor's actual Shopify store policies (`shop.shopPolicies`, Shopify Admin GraphQL API, live query 2026-09-18).

**Shopify result: only a Privacy Policy exists.** `shopPolicies` returned exactly one row, `type: PRIVACY_POLICY`. All other policy types Shopify supports — `REFUND_POLICY`, `SHIPPING_POLICY`, `TERMS_OF_SERVICE`, `TERMS_OF_SALE`, `LEGAL_NOTICE`, `SUBSCRIPTION_POLICY`, `CONTACT_INFORMATION` — are unset on this store. So there is no Shopify refund/return/shipping/warranty text to conflict with the user's stated facts; the facts below are the ONLY source of truth for those topics right now, not a reconciliation of two overlapping texts.

**Flagged, not a silent override — action item, not fixed automatically:**
- No refund/return policy published on Shopify Legal settings. The facts below (genuine-issue return, WhatsApp replacement) exist only in this file and nowhere on the storefront/checkout. Recommend publishing a matching Refund Policy in Shopify admin so checkout/storefront and the voice agent agree.
- No shipping policy published on Shopify. Nothing in the user's fixed facts covers shipping either — flagged as an open gap, not filled here since no source (user or Shopify) supplied shipping terms.
- No Terms of Service published on Shopify.
- Privacy Policy exists (contact: +91 95 1922 2889, smith.gauravkumar@gmail.com) but is not agent-relevant — customer support contact below uses the user's stated `support@zyvor.fashion` instead, which does not match the phone/email on file in the Shopify privacy policy. Flagged: two different support contacts exist across sources (Shopify privacy policy vs. this file) — confirm which is current before the agent goes live with either.

No conflicts found between the user's fixed facts and Shopify data on warranty, water resistance, quality, returns, or replacement — Shopify simply has no policy text for these topics to conflict with.

## Reconciled policy facts (agent-ready)

**Warranty**
Every Zyvor product has a 1 year warranty. This is uniform across all categories — never say "limited warranty" or "warranty not available." Always state: "1 year warranty."

**Water resistance**
Every Zyvor product is water resistant.

**Quality**
Every Zyvor product is high quality.

**Returns**
If a product has a genuine issue, it can be returned. Returns for genuine issues are always available — do not refuse or hedge on this.

**Replacement**
Replacement is available. Customer must send a WhatsApp message to request it.

**Customer support**
Email support@zyvor.fashion, or visit the website.

## Gaps — not answerable from either source

- Shipping cost, delivery timelines, and shipping areas — no policy text from either the user's facts or Shopify.
- Exact return/replacement window (days) — "genuine issue" is the stated condition, but no time limit was supplied by either source.
- Refund method/timeline (store credit vs. original payment, processing time) — not supplied.

Agent should not invent answers to these — defer to "please check with support@zyvor.fashion" per the stated customer-support fact.
