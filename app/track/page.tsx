"use client";
import { useState, useEffect } from "react";
import ShipMantraLogo from "@/app/components/brand/ShipMantraLogo";
import { Assistant } from "next/font/google";

const STOREFRONT = "https://zyvor.fashion";

// Matches the live zyvor.fashion storefront's theme tokens (color-scheme-1 /
// base.css, inspected 2026-08-31): black background, white foreground, the
// theme's own font (Assistant), 0px button/input radius, uppercase
// letter-spaced headings and buttons, light-gray primary button w/ near-black
// text. This page intentionally does NOT use next/font's default (Geist) —
// it must read as an extension of the storefront, not the dashboard.
const assistant = Assistant({ subsets: ["latin"], weight: ["400", "600", "700"] });

const BG = "#000000";
const PANEL_BG = "#0c0c0c";
const BORDER = "rgba(255,255,255,0.14)";
const BORDER_SOFT = "rgba(255,255,255,0.08)";
const FG = "#ffffff";
const FG_MUTED = "rgba(255,255,255,0.55)";
const FG_FAINT = "rgba(255,255,255,0.35)";
const BUTTON_BG = "#d9d9d9"; // --color-button on the storefront's black color-scheme
const BUTTON_BG_HOVER = "#ffffff";
const BUTTON_TEXT = "#111111";
const SUPPORT_EMAIL = "support@zyvor.fashion";

interface TimelineEvent {
  statusLabel: string;
  date: string | null;
  location: string | null;
}

interface Tracking {
  orderNumber: string;
  awb: string;
  courier: string | null;
  city: string | null;
  items: string[];
  status: string;
  statusLabel: string;
  expectedDelivery: string | null;
  lastUpdate: string | null;
  timeline: TimelineEvent[];
  categories: string[];
  purchasedProductIds: string[];
}

interface UpsellProduct {
  id: string;
  title: string;
  handle: string;
  imageUrl: string | null;
  price: string | null;
  currency: string | null;
  variantId: string | null;
}

interface UpsellData {
  pairing: { title: string; products: UpsellProduct[] };
}

function formatPrice(price: string | null, currency: string | null): string {
  if (!price) return "";
  const amt = parseFloat(price);
  if (isNaN(amt)) return "";
  if (currency === "INR") return `₹${Math.round(amt).toLocaleString("en-IN")}`;
  return `${currency ?? ""} ${amt}`.trim();
}

interface OrderPick {
  orderName: string;
  date: string;
  items: string[];
}

type ResultState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "single"; tracking: Tracking }
  | { kind: "multiple"; orders: OrderPick[] }
  | { kind: "not_found" }
  | { kind: "not_shipped" }
  | { kind: "error"; message: string };

function formatDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

// Statuses that get a semantic color (delivery success/failure) — everything
// else stays on-brand monochrome (white = current, faint white = past).
const STATUS_ACCENT: Record<string, string> = {
  delivered: "#4ade80",
  rto: "#f87171",
  cancelled: "#f87171",
};

export default function TrackPage() {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<ResultState>({ kind: "idle" });
  const [upsell, setUpsell] = useState<UpsellData | null>(null);

  async function loadUpsell(categories: string[], excludeProductIds: string[], excludeTitles: string[]) {
    try {
      const params = new URLSearchParams();
      if (categories.length > 0) params.set("categories", categories.join(","));
      if (excludeProductIds.length > 0) params.set("exclude", excludeProductIds.join(","));
      for (const t of excludeTitles) params.append("title", t);
      const qs = params.toString();
      const res = await fetch(`/api/track/upsell${qs ? `?${qs}` : ""}`);
      const data = await res.json();
      setUpsell(data);
    } catch {
      // Non-critical section — leave whatever upsell state we already have.
    }
  }

  // Upsell only loads after a successful track — no products shown on the
  // bare landing page. Excludes the purchased category/categories and the
  // exact purchased product(s), showing a mix of everything else instead.
  // Titles are also passed as a belt-and-suspenders exclusion — some older
  // orders were synced before line items carried a productId, so the
  // ID-based exclusion alone can miss them.
  useEffect(() => {
    if (result.kind === "single") loadUpsell(result.tracking.categories, result.tracking.purchasedProductIds, result.tracking.items);
    else setUpsell(null);
  }, [result]);

  async function runLookup(q: string, orderName?: string) {
    setResult({ kind: "loading" });
    try {
      const res = await fetch("/api/track", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q, orderName }),
      });
      const data = await res.json();
      if (res.status === 429) {
        setResult({ kind: "error", message: data.message || "Too many requests. Please try again shortly." });
        return;
      }
      if (data.type === "single") setResult({ kind: "single", tracking: data.tracking });
      else if (data.type === "multiple") setResult({ kind: "multiple", orders: data.orders });
      else if (data.type === "not_found") setResult({ kind: "not_found" });
      else if (data.type === "not_shipped") setResult({ kind: "not_shipped" });
      else setResult({ kind: "error", message: data.message || "Something went wrong. Please try again." });
    } catch {
      setResult({ kind: "error", message: "Couldn't reach the server. Please try again." });
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    runLookup(query.trim());
  }

  const loading = result.kind === "loading";

  return (
    <div
      className={assistant.className}
      style={{
        minHeight: "100vh",
        background: BG,
        color: FG,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        padding: "48px 16px",
      }}
    >
      <div style={{ width: "100%", maxWidth: 440 }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", marginBottom: 30 }}>
          <a href={STOREFRONT} target="_blank" rel="noopener noreferrer" style={{ display: "block" }}>
            {/* eslint-disable-next-line @next/next/no-img-element -- plain <img>, not next/image: avoids the optimizer and keeps this public page's asset delivery independent of the dashboard's image config */}
            <img src="/zyvor-logo-sm.png" alt="Zyvor" width={104} height={104} style={{ display: "block" }} />
          </a>
          <h1
            style={{
              marginTop: 16,
              fontSize: 22,
              fontWeight: 700,
              letterSpacing: "2px",
              textTransform: "uppercase",
              color: FG,
              textAlign: "center",
            }}
          >
            Track Your Order
          </h1>
        </div>

        <form onSubmit={handleSubmit} style={{ background: PANEL_BG, border: `1px solid ${BORDER}`, padding: 22 }}>
          <label
            htmlFor="track-query"
            style={{ display: "block", fontSize: 11, fontWeight: 600, letterSpacing: "1px", textTransform: "uppercase", color: FG_MUTED, marginBottom: 10 }}
          >
            Tracking number (AWB) or checkout mobile number
          </label>
          <input
            id="track-query"
            type="text"
            inputMode="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="e.g. 9876543210 or AWB123456789"
            style={{
              width: "100%",
              padding: "13px 14px",
              fontSize: 15,
              fontFamily: "inherit",
              background: "#000000",
              border: `1px solid ${BORDER}`,
              borderRadius: 0,
              outline: "none",
              boxSizing: "border-box",
              color: FG,
            }}
          />
          <button
            type="submit"
            disabled={loading || !query.trim()}
            style={{
              width: "100%",
              marginTop: 14,
              padding: "13px 14px",
              fontSize: 13,
              fontWeight: 700,
              letterSpacing: "2px",
              textTransform: "uppercase",
              fontFamily: "inherit",
              color: BUTTON_TEXT,
              background: loading || !query.trim() ? "rgba(217,217,217,0.35)" : BUTTON_BG,
              border: `1px solid ${loading || !query.trim() ? "rgba(217,217,217,0.35)" : BUTTON_BG}`,
              borderRadius: 0,
              cursor: loading || !query.trim() ? "not-allowed" : "pointer",
              transition: "background 0.15s ease",
            }}
            onMouseEnter={(e) => {
              if (!loading && query.trim()) e.currentTarget.style.background = BUTTON_BG_HOVER;
            }}
            onMouseLeave={(e) => {
              if (!loading && query.trim()) e.currentTarget.style.background = BUTTON_BG;
            }}
          >
            {loading ? "Tracking…" : "Track"}
          </button>
          <p style={{ marginTop: 14, fontSize: 12.5, color: FG_FAINT, lineHeight: 1.5 }}>
            Tip: enter the 10-digit mobile number you used at checkout to find your order.
          </p>
        </form>

        <div style={{ marginTop: 22 }}>
          {result.kind === "not_found" && <InfoBanner text="No order found for that number. Double-check and try again, or contact support below." />}

          {result.kind === "not_shipped" && (
            <InfoBanner text="Your order has been placed but hasn't shipped yet. Please check back soon." />
          )}

          {result.kind === "error" && <InfoBanner text={result.message} tone="error" />}

          {result.kind === "multiple" && (
            <div style={{ background: PANEL_BG, border: `1px solid ${BORDER}`, padding: 18 }}>
              <p style={{ fontSize: 11, letterSpacing: "1px", textTransform: "uppercase", color: FG_MUTED, marginBottom: 12, fontWeight: 600 }}>
                {result.orders.length} orders found — select one
              </p>
              {result.orders.map((o) => (
                <button
                  key={o.orderName}
                  onClick={() => runLookup(query.trim(), o.orderName)}
                  style={{
                    display: "block",
                    width: "100%",
                    textAlign: "left",
                    padding: "13px 14px",
                    marginBottom: 8,
                    background: "#000000",
                    border: `1px solid ${BORDER_SOFT}`,
                    borderRadius: 0,
                    cursor: "pointer",
                    color: FG,
                    fontFamily: "inherit",
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: 14, letterSpacing: "0.5px" }}>Order {o.orderName}</div>
                  <div style={{ fontSize: 12.5, color: FG_MUTED, marginTop: 3 }}>
                    {formatDate(o.date)}
                    {o.items.length > 0 ? ` · ${o.items.slice(0, 2).join(", ")}${o.items.length > 2 ? "…" : ""}` : ""}
                  </div>
                </button>
              ))}
            </div>
          )}

          {result.kind === "single" && <TrackingResult tracking={result.tracking} />}
          {result.kind === "single" && upsell && upsell.pairing.products.length > 0 && (
            <div style={{ marginTop: 32 }}>
              <PairingGrid pairing={upsell.pairing} />
            </div>
          )}
        </div>
      </div>

      <div style={{ width: "100%", maxWidth: 440, marginTop: 48, textAlign: "center", fontSize: 12, color: FG_FAINT, letterSpacing: "0.3px" }}>
        Need help? Write to{" "}
        <a href={`mailto:${SUPPORT_EMAIL}`} style={{ color: FG_MUTED, fontWeight: 600, textDecoration: "underline", textUnderlineOffset: 3 }}>
          {SUPPORT_EMAIL}
        </a>{" "}
        · Zyvor
      </div>
      <a href="https://shipmantra.in" target="_blank" rel="noopener noreferrer" style={{ marginTop: 14, display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11, color: FG_FAINT, textDecoration: "none" }}>
        <ShipMantraLogo variant="mark" theme="dark" size={12} title="" />
        Powered by ShipMantra
      </a>
    </div>
  );
}

function PairingGrid({ pairing }: { pairing: UpsellData["pairing"] }) {
  const [addedId, setAddedId] = useState<string | null>(null);

  useEffect(() => {
    if (!addedId) return;
    const t = setTimeout(() => setAddedId(null), 2500);
    return () => clearTimeout(t);
  }, [addedId]);

  // Shopify's shorthand cart permalink (/cart/{variant}:{qty}) always lands
  // on native /checkout regardless of any return_to param — it's meant for
  // one-click checkout links, not for adding to cart. The /cart/add GET
  // endpoint is the one that actually honors return_to, landing back on the
  // real store cart so the site's GoKwik/Fastrr checkout still fires.
  // Opened in a new tab (cross-domain: this page is track.zyvor.fashion, the
  // cart lives on zyvor.fashion) so the tracking tab stays open and we can
  // show an in-page "Added" confirmation.
  function handleAddToCart(p: UpsellProduct) {
    if (!p.variantId) return;
    window.open(`${STOREFRONT}/cart/add?id=${p.variantId}&quantity=1&return_to=${encodeURIComponent("/cart")}`, "_blank", "noopener,noreferrer");
    setAddedId(p.id);
  }

  return (
    <div>
      <div style={{ fontSize: 13, fontWeight: 700, letterSpacing: "2px", textTransform: "uppercase", color: FG, marginBottom: 16, textAlign: "center" }}>
        {pairing.title}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 12 }}>
        {pairing.products.map((p) => {
          const added = addedId === p.id;
          return (
            <div key={p.id} style={{ background: PANEL_BG, border: `1px solid ${BORDER}`, display: "flex", flexDirection: "column" }}>
              <a href={`${STOREFRONT}/products/${p.handle}`} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "none", color: FG, display: "block" }}>
                <div style={{ width: "100%", aspectRatio: "1 / 1", background: "#000000", overflow: "hidden" }}>
                  {p.imageUrl && (
                    // eslint-disable-next-line @next/next/no-img-element -- storefront-hosted CDN image, no local optimizer involved
                    <img src={p.imageUrl} alt={p.title} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                  )}
                </div>
                <div style={{ padding: "10px 10px 0" }}>
                  <div
                    style={{
                      fontSize: 12.5,
                      lineHeight: 1.35,
                      color: FG,
                      overflow: "hidden",
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical",
                      minHeight: "2.7em",
                    }}
                  >
                    {p.title}
                  </div>
                  {p.price && <div style={{ fontSize: 12.5, color: FG_MUTED, marginTop: 5, fontWeight: 600 }}>{formatPrice(p.price, p.currency)}</div>}
                </div>
              </a>

              {p.variantId ? (
                <button
                  type="button"
                  onClick={() => handleAddToCart(p)}
                  style={{
                    display: "block",
                    margin: 10,
                    marginTop: 10,
                    padding: "9px 10px",
                    fontSize: 11,
                    fontWeight: 700,
                    letterSpacing: "1px",
                    textTransform: "uppercase",
                    textAlign: "center",
                    color: added ? FG : BUTTON_TEXT,
                    background: added ? "transparent" : BUTTON_BG,
                    border: added ? `1px solid ${BORDER}` : "none",
                    fontFamily: "inherit",
                    cursor: "pointer",
                  }}
                >
                  {added ? "Added ✓" : "Add to Cart"}
                </button>
              ) : (
                <a
                  href={`${STOREFRONT}/products/${p.handle}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    display: "block",
                    margin: 10,
                    marginTop: 10,
                    padding: "9px 10px",
                    fontSize: 11,
                    fontWeight: 700,
                    letterSpacing: "1px",
                    textTransform: "uppercase",
                    textAlign: "center",
                    color: BUTTON_TEXT,
                    background: BUTTON_BG,
                    textDecoration: "none",
                  }}
                >
                  Select Options
                </a>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function InfoBanner({ text, tone = "neutral" }: { text: string; tone?: "neutral" | "error" }) {
  const borderColor = tone === "error" ? "#f87171" : "rgba(255,255,255,0.35)";
  const textColor = tone === "error" ? "#f87171" : FG_MUTED;
  return (
    <div style={{ background: PANEL_BG, border: `1px solid ${BORDER}`, borderLeft: `3px solid ${borderColor}`, padding: "16px 18px", color: textColor, fontSize: 14, lineHeight: 1.5 }}>
      {text}
    </div>
  );
}

function TrackingResult({ tracking }: { tracking: Tracking }) {
  const accent = STATUS_ACCENT[tracking.status] ?? FG;
  return (
    <div style={{ background: PANEL_BG, border: `1px solid ${BORDER}` }}>
      <div style={{ padding: "20px 22px", borderBottom: `1px solid ${BORDER_SOFT}` }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginBottom: 14 }}>
          <div>
            <div style={{ fontSize: 11, letterSpacing: "1px", textTransform: "uppercase", color: FG_FAINT, fontWeight: 600 }}>
              Order {tracking.orderNumber}
            </div>
            {tracking.items.length > 0 && <div style={{ fontSize: 14, color: FG, marginTop: 4 }}>{tracking.items.slice(0, 3).join(", ")}</div>}
          </div>
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: "1px",
              textTransform: "uppercase",
              color: accent,
              border: `1px solid ${accent}`,
              padding: "6px 10px",
              whiteSpace: "nowrap",
            }}
          >
            {tracking.statusLabel}
          </span>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, fontSize: 12.5 }}>
          <div>
            <div style={{ color: FG_FAINT, letterSpacing: "0.5px", textTransform: "uppercase", fontSize: 10.5 }}>AWB</div>
            <div style={{ color: FG, fontWeight: 600, marginTop: 3 }}>{tracking.awb}</div>
          </div>
          {tracking.courier && (
            <div>
              <div style={{ color: FG_FAINT, letterSpacing: "0.5px", textTransform: "uppercase", fontSize: 10.5 }}>Courier</div>
              <div style={{ color: FG, fontWeight: 600, marginTop: 3 }}>{tracking.courier}</div>
            </div>
          )}
          {tracking.city && (
            <div>
              <div style={{ color: FG_FAINT, letterSpacing: "0.5px", textTransform: "uppercase", fontSize: 10.5 }}>Delivery City</div>
              <div style={{ color: FG, fontWeight: 600, marginTop: 3 }}>{tracking.city}</div>
            </div>
          )}
          {tracking.expectedDelivery && (
            <div>
              <div style={{ color: FG_FAINT, letterSpacing: "0.5px", textTransform: "uppercase", fontSize: 10.5 }}>Expected Delivery</div>
              <div style={{ color: FG, fontWeight: 600, marginTop: 3 }}>{formatDate(tracking.expectedDelivery)}</div>
            </div>
          )}
        </div>
      </div>

      <div style={{ padding: "20px 22px" }}>
        {tracking.timeline.length > 0 ? (
          <>
            <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "1px", textTransform: "uppercase", color: FG_MUTED, marginBottom: 16 }}>
              Tracking History
            </div>
            <div style={{ position: "relative", paddingLeft: 20 }}>
              <div style={{ position: "absolute", left: 5, top: 5, bottom: 4, width: 1, background: BORDER }} />
              {tracking.timeline.map((ev, i) => (
                <div key={i} style={{ position: "relative", marginBottom: 18 }}>
                  <div
                    style={{
                      position: "absolute",
                      left: -20,
                      top: 4,
                      width: 9,
                      height: 9,
                      borderRadius: "50%",
                      background: i === 0 ? accent : "#000000",
                      border: `1.5px solid ${i === 0 ? accent : FG_FAINT}`,
                      boxShadow: i === 0 ? `0 0 0 3px rgba(255,255,255,0.06)` : "none",
                    }}
                  />
                  <div style={{ fontSize: 13.5, fontWeight: 600, color: i === 0 ? FG : "rgba(255,255,255,0.75)" }}>{ev.statusLabel}</div>
                  <div style={{ fontSize: 12, color: FG_FAINT, marginTop: 2 }}>
                    {formatDateTime(ev.date)}
                    {ev.location ? ` · ${ev.location}` : ""}
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : (
          <p style={{ fontSize: 13, color: FG_FAINT }}>Tracking details will appear here once your order ships.</p>
        )}
      </div>
    </div>
  );
}
