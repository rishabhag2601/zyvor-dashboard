"use client";
import { useState, useEffect, useCallback } from "react";
import { useParams } from "next/navigation";
import { FIXED_MONTHLY_COSTS, DEFAULT_TARGETS } from "@/lib/constants";
import { isStoreId, requireStoreInfo, isLegacyStoreId } from "@/lib/stores";
import { platformInfo } from "@/lib/platforms";
import Link from "next/link";
import { inr } from "@/lib/format";
import { DEFAULT_AI_CALL_COST, type ProductCostEntry } from "@/lib/costs";

interface Settings {
  [key: string]: string;
}

interface ProductRow extends ProductCostEntry {
  status?: string;
  price?: number | null;
}

function Section({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <div style={{ background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px", overflow: "hidden" }}>
      <div style={{ padding: "14px 18px", borderBottom: "1px solid #e6e9f1" }}>
        <div style={{ fontSize: "14px", fontWeight: 600, color: "#101a33" }}>{title}</div>
        {sub && <div style={{ fontSize: "11px", color: "#8a94aa", marginTop: "2px" }}>{sub}</div>}
      </div>
      <div style={{ padding: "16px 18px" }}>{children}</div>
    </div>
  );
}

function SettingField({ label, settingKey, settings, onChange, prefix = "₹", type = "number" }: {
  label: string; settingKey: string; settings: Settings; onChange: (k: string, v: string) => void; prefix?: string; type?: string;
}) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 0", borderBottom: "1px solid #e6e9f1" }}>
      <label style={{ fontSize: "13px", color: "#101a33" }}>{label}</label>
      <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
        {prefix && <span style={{ fontSize: "13px", color: "#4a5670" }}>{prefix}</span>}
        <input
          type={type}
          value={settings[settingKey] ?? ""}
          onChange={(e) => onChange(settingKey, e.target.value)}
          style={{
            width: "100px", background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "6px",
            padding: "5px 8px", color: "#101a33", fontSize: "13px", outline: "none", textAlign: "right",
          }}
        />
      </div>
    </div>
  );
}

function ConnectionCard({ name, description, envVars, connected, action }: {
  name: string; description: string; envVars: string[]; connected: boolean;
  action?: React.ReactNode;
}) {
  return (
    <div style={{ border: "1px solid #e6e9f1", borderRadius: "10px", padding: "14px 16px", marginBottom: "10px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "8px" }}>
        <div>
          <div style={{ fontSize: "14px", fontWeight: 600, color: "#101a33" }}>{name}</div>
          <div style={{ fontSize: "12px", color: "#4a5670", marginTop: "2px" }}>{description}</div>
        </div>
        <span style={{
          background: connected ? "rgba(15, 153, 96,0.15)" : "rgba(245,158,11,0.15)",
          color: connected ? "#0f9960" : "#b45309",
          border: `1px solid ${connected ? "rgba(15, 153, 96,0.3)" : "rgba(245,158,11,0.3)"}`,
          borderRadius: "20px", padding: "3px 10px", fontSize: "11px", fontWeight: 600,
        }}>
          {connected ? "Connected" : "Not Configured"}
        </span>
      </div>
      {action && <div style={{ marginBottom: "10px" }}>{action}</div>}
      {envVars.length > 0 && <div style={{ background: "#f7f8fc", border: "1px solid #e6e9f1", borderRadius: "8px", padding: "10px 12px" }}>
        {envVars.map((v) => (
          <div key={v} style={{ fontSize: "12px", color: "#4a54e1", fontFamily: "var(--font-geist-mono), monospace", marginBottom: "3px" }}>
            {v}
          </div>
        ))}
        <div style={{ fontSize: "11px", color: "#8a94aa", marginTop: "4px" }}>Add to .env.local and restart, or use the input above</div>
      </div>}
    </div>
  );
}

interface ConnectionStatus { shopify: boolean; store?: boolean; meta: boolean; shipmozo: boolean; }

const COST_COLS: { key: keyof ProductCostEntry; label: string }[] = [
  { key: "product", label: "Product" },
  { key: "transport", label: "Transport" },
  { key: "packaging", label: "Packaging" },
  { key: "shipping", label: "Shipping" },
  { key: "transactionFee", label: "Txn Fee" },
];

export default function SettingsPage() {
  const params = useParams<{ store: string }>();
  const store = isStoreId(params.store) ? params.store : "towish";
  const storeInfo = requireStoreInfo(store);
  // Towish shows its legacy defaults for untouched fields; other stores start at 0.
  const legacyDefaults = store === "towish";

  const [settings, setSettings] = useState<Settings>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [status, setStatus] = useState<ConnectionStatus>({ shopify: false, meta: false, shipmozo: false });
  const [metaToken, setMetaToken] = useState("");
  const [savingMeta, setSavingMeta] = useState(false);
  const [savedMeta, setSavedMeta] = useState(false);
  const [shipmozoCreds, setShipmozoCreds] = useState({ public_key: "", private_key: "" });
  const [savingShipmozo, setSavingShipmozo] = useState(false);
  const [savedShipmozo, setSavedShipmozo] = useState(false);
  const [shipmozoPrefix, setShipmozoPrefix] = useState("");
  const [savingPrefix, setSavingPrefix] = useState(false);
  const [savedPrefix, setSavedPrefix] = useState(false);

  // Product costs (pulled from this store's Shopify catalog)
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [shopifyConnected, setShopifyConnected] = useState(true);
  const [productsLoading, setProductsLoading] = useState(true);
  const [savingCosts, setSavingCosts] = useState(false);
  const [savedCosts, setSavedCosts] = useState(false);

  const fetchSettings = useCallback(async () => {
    const [r, s] = await Promise.all([fetch("/api/settings"), fetch("/api/status")]);
    const [data, statusData] = await Promise.all([r.json(), s.json()]);
    setSettings(data);
    setStatus(statusData);
    setLoading(false);
  }, []);

  const fetchProducts = useCallback(async () => {
    setProductsLoading(true);
    try {
      const r = await fetch("/api/product-costs");
      const data = await r.json();
      setProducts(data.products ?? []);
      setShopifyConnected(data.shopifyConnected ?? false);
    } catch {
      setProducts([]);
      setShopifyConnected(false);
    }
    setProductsLoading(false);
  }, []);

  useEffect(() => { fetchSettings(); fetchProducts(); }, [fetchSettings, fetchProducts]);

  const saveMetaToken = async () => {
    if (!metaToken.trim()) return;
    setSavingMeta(true);
    await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ meta_access_token: metaToken.trim() }),
    });
    setSavingMeta(false);
    setSavedMeta(true);
    setMetaToken("");
    setTimeout(() => setSavedMeta(false), 2000);
    fetchSettings();
  };

  const saveShipmozoCreds = async () => {
    if (!shipmozoCreds.public_key.trim() || !shipmozoCreds.private_key.trim()) return;
    setSavingShipmozo(true);
    await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shipmozo_public_key: shipmozoCreds.public_key.trim(),
        shipmozo_private_key: shipmozoCreds.private_key.trim(),
      }),
    });
    setSavingShipmozo(false);
    setSavedShipmozo(true);
    setShipmozoCreds({ public_key: "", private_key: "" });
    setTimeout(() => setSavedShipmozo(false), 2000);
    fetchSettings();
  };

  const saveShipmozoPrefix = async () => {
    if (!shipmozoPrefix.trim()) return;
    setSavingPrefix(true);
    await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shipmozo_order_prefix: shipmozoPrefix.trim() }),
    });
    setSavingPrefix(false);
    setSavedPrefix(true);
    setTimeout(() => setSavedPrefix(false), 2000);
    fetchSettings();
  };

  const handleChange = (key: string, value: string) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const handleSave = async () => {
    setSaving(true);
    await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings),
    });
    setSaving(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  const handleCostChange = (productId: string, key: keyof ProductCostEntry, value: string) => {
    setProducts((prev) => prev.map((p) => (p.productId === productId ? { ...p, [key]: value === "" ? 0 : Number(value) } : p)));
  };

  const saveProductCosts = async () => {
    setSavingCosts(true);
    await fetch("/api/product-costs", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ products }),
    });
    setSavingCosts(false);
    setSavedCosts(true);
    setTimeout(() => setSavedCosts(false), 2000);
    fetchProducts();
  };

  const getVal = (key: string, def: number) =>
    settings[key] !== undefined ? Number(settings[key]) : def;
  const fixedDef = (v: number) => (legacyDefaults ? v : 0);

  const shopifyAction = !status.shopify ? (
    <a href={`/api/shopify/install?store=${store}`} style={{
      display: "inline-block", padding: "7px 16px", background: "#4a54e1",
      color: "white", borderRadius: "7px", fontSize: "12px", fontWeight: 600,
      textDecoration: "none",
    }}>
      Connect Shopify via OAuth →
    </a>
  ) : null;

  const metaAction = !status.meta ? (
    <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
      <input
        type="password"
        placeholder="Paste Meta access token…"
        value={metaToken}
        onChange={(e) => setMetaToken(e.target.value)}
        style={{
          flex: 1, background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "6px",
          padding: "6px 10px", color: "#101a33", fontSize: "12px", outline: "none",
        }}
      />
      <button
        onClick={saveMetaToken}
        disabled={savingMeta || !metaToken.trim()}
        style={{
          padding: "6px 14px", background: savedMeta ? "#0f9960" : "#4a54e1",
          color: "white", border: "none", borderRadius: "6px", fontSize: "12px",
          fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap",
        }}
      >
        {savedMeta ? "Saved!" : savingMeta ? "Saving…" : "Save Token"}
      </button>
    </div>
  ) : null;

  const p = store.toUpperCase();
  // Signup stores connect the platform they picked at signup from the setup
  // checklist on Today; the legacy stores keep the Shopify env/OAuth card.
  const platform = platformInfo(storeInfo.platform);
  const storeCard = isLegacyStoreId(store)
    ? {
        name: "Shopify",
        description: `Orders, revenue, and product data for ${storeInfo.domain}`,
        envVars: [`${p}_SHOPIFY_STORE=xxxx.myshopify.com`, `${p}_SHOPIFY_CLIENT_ID=…`, `${p}_SHOPIFY_CLIENT_SECRET=…`],
        connected: status.shopify,
        action: shopifyAction,
      }
    : {
        name: platform.label,
        description: `Orders and revenue for ${storeInfo.domain}`,
        envVars: [],
        connected: !!status.store,
        action: status.store ? null : platform.connect === "self"
          ? <Link href={`/${store}`} style={{ fontSize: "12px", fontWeight: 600 }}>{platform.stepLabel} from the setup checklist →</Link>
          : <span style={{ fontSize: "12px", color: "#4a5670" }}>Your onboarding manager connects it on the onboarding call.</span>,
      };
  const connections = [
    storeCard,
    {
      name: "Meta Ads",
      description: "Campaign spend, impressions, and conversions (synced nightly via MCP)",
      envVars: [`${p}_META_AD_ACCOUNT_ID=…`],
      connected: status.meta,
      action: metaAction,
    },
    {
      name: "Shipmozo",
      description: "Orders, courier assignment, tracking, labels, warehouses & returns",
      envVars: ["SHIPMOZO_PUBLIC_KEY=your_public_key", "SHIPMOZO_PRIVATE_KEY=your_private_key"],
      connected: status.shipmozo,
      action: (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {!status.shipmozo && (
            <>
              <input placeholder="Public key" value={shipmozoCreds.public_key}
                onChange={(e) => setShipmozoCreds((prev) => ({ ...prev, public_key: e.target.value }))}
                style={{ background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "6px", padding: "6px 10px", color: "#101a33", fontSize: "12px", outline: "none" }} />
              <div style={{ display: "flex", gap: "8px" }}>
                <input placeholder="Private key" type="password" value={shipmozoCreds.private_key}
                  onChange={(e) => setShipmozoCreds((prev) => ({ ...prev, private_key: e.target.value }))}
                  style={{ flex: 1, background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "6px", padding: "6px 10px", color: "#101a33", fontSize: "12px", outline: "none" }} />
                <button onClick={saveShipmozoCreds} disabled={savingShipmozo}
                  style={{ padding: "6px 14px", background: savedShipmozo ? "#0f9960" : "#4a54e1", color: "white", border: "none", borderRadius: "6px", fontSize: "12px", fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" }}>
                  {savedShipmozo ? "Saved!" : savingShipmozo ? "Saving…" : "Save"}
                </button>
              </div>
            </>
          )}
          <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
            <input
              placeholder={`Order ID prefix (e.g. ${settings.shipmozo_order_prefix || "54797PD"})`}
              value={shipmozoPrefix}
              onChange={(e) => setShipmozoPrefix(e.target.value)}
              style={{ flex: 1, background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "6px", padding: "6px 10px", color: "#101a33", fontSize: "12px", outline: "none" }}
            />
            <button onClick={saveShipmozoPrefix} disabled={savingPrefix || !shipmozoPrefix.trim()}
              style={{ padding: "6px 14px", background: savedPrefix ? "#0f9960" : "#4a54e1", color: "white", border: "none", borderRadius: "6px", fontSize: "12px", fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" }}>
              {savedPrefix ? "Saved!" : savingPrefix ? "Saving…" : "Set Prefix"}
            </button>
          </div>
          {settings.shipmozo_order_prefix && (
            <div style={{ fontSize: "11px", color: "#0f9960" }}>Current prefix: <strong>{settings.shipmozo_order_prefix}</strong> (e.g. order #1464 → {settings.shipmozo_order_prefix}1464)</div>
          )}
        </div>
      ),
    },
  ];

  if (loading) return <div style={{ padding: "40px 28px", color: "#8a94aa" }}>Loading settings…</div>;

  return (
    <div style={{ padding: "28px 32px", maxWidth: "1000px", margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "24px" }}>
        <div>
          <h1 style={{ fontSize: "24px", fontWeight: 800, color: "#101a33", margin: 0 }}>
            Settings
            <span style={{ marginLeft: "10px", fontSize: "12px", fontWeight: 600, color: storeInfo.color, background: `${storeInfo.color}1a`, border: `1px solid ${storeInfo.color}33`, borderRadius: "20px", padding: "3px 10px", verticalAlign: "middle" }}>
              {storeInfo.name}
            </span>
          </h1>
          <p style={{ fontSize: "12px", color: "#8a94aa", marginTop: "3px" }}>Costs, targets, and connections for {storeInfo.domain} — each store has its own configuration</p>
        </div>
        <button
          onClick={handleSave}
          disabled={saving}
          style={{
            padding: "8px 20px", borderRadius: "8px", border: "none",
            background: saved ? "#0f9960" : saving ? "#d6dbe6" : storeInfo.color,
            color: "white", fontSize: "13px", fontWeight: 600, cursor: saving ? "not-allowed" : "pointer",
            transition: "background 0.2s",
          }}
        >
          {saved ? "Saved!" : saving ? "Saving…" : "Save Changes"}
        </button>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>

        {/* ── 1. Product Costs (from Shopify catalog) ── */}
        <Section
          title="Product Costs"
          sub={shopifyConnected
            ? `Live catalog from ${storeInfo.domain} — set per-unit costs, used in P&L and profit calculations`
            : `Shopify not reachable for ${storeInfo.name} — showing saved cost rows only`}
        >
          {productsLoading ? (
            <div style={{ color: "#8a94aa", fontSize: "13px", padding: "8px 0" }}>Loading products…</div>
          ) : products.length === 0 ? (
            <div style={{ color: "#8a94aa", fontSize: "13px", padding: "8px 0" }}>
              No products found. {shopifyConnected ? "The store has no products yet." : `Configure ${p}_SHOPIFY_* credentials to pull the catalog.`}
            </div>
          ) : (
            <>
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead>
                    <tr>
                      {["Product", "Price", ...COST_COLS.map((c) => c.label), "Total", "Margin"].map((h) => (
                        <th key={h} style={{ textAlign: h === "Product" ? "left" : "right", padding: "8px 10px", fontSize: "11px", fontWeight: 600, letterSpacing: "0.05em", textTransform: "uppercase", color: "#8a94aa", borderBottom: "1px solid #e6e9f1", whiteSpace: "nowrap" }}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {products.map((prod) => {
                      const total = COST_COLS.reduce((s, c) => s + (Number(prod[c.key]) || 0), 0);
                      const margin = prod.price != null ? prod.price - total : null;
                      return (
                        <tr key={prod.productId} style={{ borderBottom: "1px solid #e6e9f1" }}>
                          <td style={{ padding: "9px 10px", fontSize: "13px", color: "#101a33", maxWidth: "220px" }}>
                            {prod.title}
                            {prod.status && prod.status !== "ACTIVE" && (
                              <span style={{ marginLeft: "6px", fontSize: "10px", color: "#b45309" }}>({prod.status.toLowerCase()})</span>
                            )}
                            {!prod.saved && total === 0 && (
                              <span style={{ marginLeft: "6px", fontSize: "10px", color: "#8a94aa" }}>· costs not set</span>
                            )}
                          </td>
                          <td style={{ padding: "9px 10px", fontSize: "12px", color: "#4a5670", textAlign: "right", whiteSpace: "nowrap" }}>
                            {prod.price != null ? inr(prod.price) : "—"}
                          </td>
                          {COST_COLS.map((c) => (
                            <td key={c.key} style={{ padding: "6px 4px", textAlign: "right" }}>
                              <input
                                type="number"
                                value={Number(prod[c.key]) || ""}
                                placeholder="0"
                                onChange={(e) => handleCostChange(prod.productId, c.key, e.target.value)}
                                style={{ width: "72px", background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "6px", padding: "5px 7px", color: "#101a33", fontSize: "12px", outline: "none", textAlign: "right" }}
                              />
                            </td>
                          ))}
                          <td style={{ padding: "9px 10px", fontSize: "12px", fontWeight: 700, color: "#dc2f4a", textAlign: "right", whiteSpace: "nowrap" }}>{inr(total)}</td>
                          <td style={{ padding: "9px 10px", fontSize: "12px", fontWeight: 700, color: margin == null ? "#8a94aa" : margin >= 0 ? "#0f9960" : "#dc2f4a", textAlign: "right", whiteSpace: "nowrap" }}>
                            {margin == null ? "—" : inr(margin)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "12px" }}>
                <button
                  onClick={fetchProducts}
                  style={{ padding: "7px 14px", borderRadius: "7px", border: "1px solid #d6dbe6", background: "transparent", color: "#4a5670", fontSize: "12px", cursor: "pointer" }}
                >
                  ↺ Refresh from Shopify
                </button>
                <button
                  onClick={saveProductCosts}
                  disabled={savingCosts}
                  style={{ padding: "7px 16px", borderRadius: "7px", border: "none", background: savedCosts ? "#0f9960" : storeInfo.color, color: "white", fontSize: "12px", fontWeight: 600, cursor: savingCosts ? "not-allowed" : "pointer" }}
                >
                  {savedCosts ? "Saved!" : savingCosts ? "Saving…" : "Save Product Costs"}
                </button>
              </div>
            </>
          )}
        </Section>

        {/* ── 2a. Advertising Extras ── */}
        <Section title="Advertising Extras" sub={`Pro-rated daily, deducted under Advertising in ${storeInfo.name}'s P&L`}>
          <div>
            <SettingField label="GoKwik-Engage" settingKey="ad_gokwik_engage" settings={{ ad_gokwik_engage: String(getVal("ad_gokwik_engage", fixedDef(5500))) }} onChange={handleChange} />
          </div>
        </Section>

        {/* ── 2b. Rental ── */}
        <Section title="Rental" sub={`Pro-rated daily, deducted from Net Profit in ${storeInfo.name}'s P&L`}>
          <div>
            {[
              { k: "fixed_warehouse_rent", l: "Warehouse Rent", def: fixedDef(FIXED_MONTHLY_COSTS.warehouseRent) },
              { k: "fixed_gokwik", l: "Platform Fees", def: fixedDef(FIXED_MONTHLY_COSTS.goKwik) },
            ].map(({ k, l, def }) => (
              <SettingField key={k} label={l} settingKey={k} settings={{ [k]: String(getVal(k, def)) }} onChange={handleChange} />
            ))}
            <div style={{ padding: "10px 0 4px", borderTop: "2px solid #d6dbe6", marginTop: "4px" }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ fontSize: "13px", fontWeight: 700, color: "#101a33" }}>Total Rental / Month</span>
                <span style={{ fontSize: "16px", fontWeight: 700, color: "#dc2f4a" }}>
                  {inr(
                    getVal("fixed_warehouse_rent", fixedDef(FIXED_MONTHLY_COSTS.warehouseRent)) +
                    getVal("fixed_gokwik", fixedDef(FIXED_MONTHLY_COSTS.goKwik))
                  )}
                </span>
              </div>
            </div>
          </div>
        </Section>

        {/* ── 2c. AI Models ── */}
        <Section title="AI Models" sub={`Pro-rated daily, deducted before Net Profit in ${storeInfo.name}'s P&L`}>
          <div>
            {[
              { k: "ai_claude", l: "Claude", def: fixedDef(2000) },
              { k: "ai_gemini", l: "Gemini", def: fixedDef(2000) },
              { k: "ai_chatgpt", l: "ChatGPT", def: fixedDef(2000) },
            ].map(({ k, l, def }) => (
              <SettingField key={k} label={l} settingKey={k} settings={{ [k]: String(getVal(k, def)) }} onChange={handleChange} />
            ))}
            <SettingField label="AI Calls — cost per answered call (not pro-rated)" settingKey="ai_call_cost" settings={{ ai_call_cost: String(getVal("ai_call_cost", DEFAULT_AI_CALL_COST)) }} onChange={handleChange} />
            <div style={{ padding: "10px 0 4px", borderTop: "2px solid #d6dbe6", marginTop: "4px" }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ fontSize: "13px", fontWeight: 700, color: "#101a33" }}>Total AI Models / Month</span>
                <span style={{ fontSize: "16px", fontWeight: 700, color: "#dc2f4a" }}>
                  {inr(
                    getVal("ai_claude", fixedDef(2000)) +
                    getVal("ai_gemini", fixedDef(2000)) +
                    getVal("ai_chatgpt", fixedDef(2000))
                  )}
                </span>
              </div>
            </div>
          </div>
        </Section>

        {/* ── 2d. Personal Costs (not company expenses) ── */}
        <Section title="Fixed Costs — Personal" sub="Not deducted from company Net Profit — reference only">
          <div>
            {[
              { k: "fixed_personal_rent", l: "Personal Rent", def: fixedDef(FIXED_MONTHLY_COSTS.personalRent) },
              { k: "fixed_maid", l: "Maid", def: fixedDef(FIXED_MONTHLY_COSTS.maid) },
              { k: "fixed_electricity", l: "Electricity", def: fixedDef(FIXED_MONTHLY_COSTS.electricity) },
              { k: "fixed_food_other", l: "Food & Other", def: fixedDef(FIXED_MONTHLY_COSTS.foodOther) },
            ].map(({ k, l, def }) => (
              <SettingField key={k} label={l} settingKey={k} settings={{ [k]: String(getVal(k, def)) }} onChange={handleChange} />
            ))}
            <div style={{ padding: "10px 0 4px", borderTop: "2px solid #d6dbe6", marginTop: "4px" }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ fontSize: "13px", fontWeight: 700, color: "#101a33" }}>Total Personal / Month</span>
                <span style={{ fontSize: "16px", fontWeight: 700, color: "#4a5670" }}>
                  {inr(
                    getVal("fixed_personal_rent", fixedDef(FIXED_MONTHLY_COSTS.personalRent)) +
                    getVal("fixed_maid", fixedDef(FIXED_MONTHLY_COSTS.maid)) +
                    getVal("fixed_electricity", fixedDef(FIXED_MONTHLY_COSTS.electricity)) +
                    getVal("fixed_food_other", fixedDef(FIXED_MONTHLY_COSTS.foodOther))
                  )}
                </span>
              </div>
            </div>
          </div>
        </Section>

        {/* ── 3. Targets & Thresholds ── */}
        <Section title="Targets & Thresholds" sub={`Colour coding and alerts for ${storeInfo.name}`}>
          <div>
            <SettingField label="Target CPP (good below ₹)" settingKey="target_cpp" settings={{ target_cpp: String(getVal("target_cpp", DEFAULT_TARGETS.targetCPP)) }} onChange={handleChange} />
            <SettingField label="Target ROAS (x)" settingKey="target_roas" settings={{ target_roas: String(getVal("target_roas", DEFAULT_TARGETS.targetROAS)) }} onChange={handleChange} prefix="" />
            <SettingField label="Bank Red Line (₹)" settingKey="bank_red_line" settings={{ bank_red_line: String(getVal("bank_red_line", DEFAULT_TARGETS.bankRedLine)) }} onChange={handleChange} />
            <SettingField label="Daily Ad Budget (₹)" settingKey="daily_ad_budget" settings={{ daily_ad_budget: String(getVal("daily_ad_budget", DEFAULT_TARGETS.dailyAdBudget)) }} onChange={handleChange} />
          </div>
          <div style={{ marginTop: "12px", padding: "12px", background: "rgba(74, 84, 225,0.06)", borderRadius: "8px", fontSize: "12px", color: "#4a5670" }}>
            CPP colour: <span style={{ color: "#0f9960" }}>Green &lt; ₹{getVal("target_cpp", DEFAULT_TARGETS.targetCPP)}</span> · <span style={{ color: "#b45309" }}>Amber ₹{getVal("target_cpp", DEFAULT_TARGETS.targetCPP)}–₹600</span> · <span style={{ color: "#dc2f4a" }}>Red &gt; ₹600</span>
          </div>
        </Section>

        {/* ── 4. API Connections ── */}
        <Section title="API Connections" sub="Connect live data sources — mock data is used when not configured">
          {connections.map((c) => (
            <ConnectionCard key={c.name} {...c} />
          ))}
        </Section>
      </div>
    </div>
  );
}
