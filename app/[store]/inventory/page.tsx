"use client";
import { useState, useEffect, useCallback, useMemo } from "react";
import { useParams } from "next/navigation";
import { isStoreId, requireStoreInfo } from "@/lib/stores";
import { storeHas } from "@/lib/storeFeatures";

interface InventoryRow {
  productId: string;
  productTitle: string;
  status: string;
  variantId: string;
  variantTitle: string;
  sku: string;
  inventoryItemId: string;
  quantity: number;
  alertSelected: boolean;
}

interface Recipient {
  id: number;
  phone: string;
  label: string;
  display: string;
}

type RowSaveState = { state: "idle" | "saving" | "ok" | "error"; message?: string };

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

export default function InventoryPage() {
  const params = useParams<{ store: string }>();
  const store = isStoreId(params.store) ? params.store : "towish";
  const storeInfo = requireStoreInfo(store);

  const [products, setProducts] = useState<InventoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [qtySort, setQtySort] = useState<"asc" | "desc" | null>(null);
  const [editedQty, setEditedQty] = useState<Record<string, string>>({});
  const [rowSave, setRowSave] = useState<Record<string, RowSaveState>>({});

  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [newPhone, setNewPhone] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [recipientError, setRecipientError] = useState<string | null>(null);
  const [addingRecipient, setAddingRecipient] = useState(false);

  const fetchProducts = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetch("/api/inventory");
      const data = await r.json();
      if (!r.ok) {
        setLoadError(data?.error ?? `HTTP ${r.status}`);
        setProducts([]);
      } else {
        setProducts(data.products ?? []);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "fetch failed");
    }
    setLoading(false);
  }, []);

  const fetchRecipients = useCallback(async () => {
    try {
      const r = await fetch("/api/inventory/recipients");
      const data = await r.json();
      setRecipients(data.recipients ?? []);
    } catch {
      setRecipients([]);
    }
  }, []);

  useEffect(() => {
    if (!storeHas(store, "inventory-alerts")) return;
    fetchProducts();
    fetchRecipients();
  }, [store, fetchProducts, fetchRecipients]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const base = !q
      ? products
      : products.filter(
          (p) =>
            p.productTitle.toLowerCase().includes(q) ||
            p.variantTitle.toLowerCase().includes(q) ||
            p.sku.toLowerCase().includes(q)
        );
    if (!qtySort) return base;
    const sorted = [...base].sort((a, b) => a.quantity - b.quantity);
    return qtySort === "asc" ? sorted : sorted.reverse();
  }, [products, search, qtySort]);

  function toggleQtySort() {
    setQtySort((s) => (s === "asc" ? "desc" : "asc"));
  }

  async function saveQty(row: InventoryRow) {
    const raw = editedQty[row.variantId];
    const quantity = raw !== undefined ? Number(raw) : row.quantity;
    if (!Number.isFinite(quantity) || quantity < 0) {
      setRowSave((s) => ({ ...s, [row.variantId]: { state: "error", message: "Invalid quantity" } }));
      return;
    }
    setRowSave((s) => ({ ...s, [row.variantId]: { state: "saving" } }));
    try {
      const r = await fetch("/api/inventory", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inventoryItemId: row.inventoryItemId, variantId: row.variantId, quantity }),
      });
      const data = await r.json();
      if (!r.ok || !data.ok) {
        setRowSave((s) => ({ ...s, [row.variantId]: { state: "error", message: data?.error ?? `HTTP ${r.status}` } }));
        return;
      }
      setRowSave((s) => ({ ...s, [row.variantId]: { state: "ok" } }));
      setProducts((ps) => ps.map((p) => (p.variantId === row.variantId ? { ...p, quantity } : p)));
      setEditedQty((e) => {
        const next = { ...e };
        delete next[row.variantId];
        return next;
      });
      setTimeout(() => setRowSave((s) => ({ ...s, [row.variantId]: { state: "idle" } })), 2500);
    } catch (err) {
      setRowSave((s) => ({ ...s, [row.variantId]: { state: "error", message: err instanceof Error ? err.message : "network error" } }));
    }
  }

  async function toggleAlert(row: InventoryRow, checked: boolean) {
    // optimistic
    setProducts((ps) => ps.map((p) => (p.variantId === row.variantId ? { ...p, alertSelected: checked } : p)));
    try {
      const r = await fetch("/api/inventory/alerts", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          variantId: row.variantId,
          selected: checked,
          productId: row.productId,
          inventoryItemId: row.inventoryItemId,
          productTitle: row.productTitle,
          variantTitle: row.variantTitle,
          sku: row.sku,
        }),
      });
      if (!r.ok) {
        setProducts((ps) => ps.map((p) => (p.variantId === row.variantId ? { ...p, alertSelected: !checked } : p)));
      }
    } catch {
      setProducts((ps) => ps.map((p) => (p.variantId === row.variantId ? { ...p, alertSelected: !checked } : p)));
    }
  }

  async function addRecipient() {
    setRecipientError(null);
    setAddingRecipient(true);
    try {
      const r = await fetch("/api/inventory/recipients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: newPhone.trim(), label: newLabel.trim() }),
      });
      const data = await r.json();
      if (!r.ok || !data.ok) {
        setRecipientError(data?.error ?? `HTTP ${r.status}`);
      } else {
        setNewPhone("");
        setNewLabel("");
        fetchRecipients();
      }
    } catch (err) {
      setRecipientError(err instanceof Error ? err.message : "network error");
    }
    setAddingRecipient(false);
  }

  async function removeRecipient(id: number) {
    await fetch("/api/inventory/recipients", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    setRecipients((rs) => rs.filter((r) => r.id !== id));
  }

  if (!storeHas(store, "inventory-alerts")) {
    return (
      <div style={{ padding: "40px 28px", color: "#8a94aa" }}>
        Inventory module is available for Zyvor only.
      </div>
    );
  }

  return (
    <div style={{ padding: "28px 32px", maxWidth: "1100px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "20px" }}>
      <div>
        <h1 style={{ fontSize: "24px", fontWeight: 800, color: "#101a33", margin: 0 }}>
          Inventory
          <span style={{ marginLeft: "10px", fontSize: "12px", fontWeight: 600, color: storeInfo.color, background: `${storeInfo.color}1a`, border: `1px solid ${storeInfo.color}33`, borderRadius: "20px", padding: "3px 10px", verticalAlign: "middle" }}>
            {storeInfo.name}
          </span>
        </h1>
        <p style={{ fontSize: "12px", color: "#8a94aa", marginTop: "3px" }}>
          Per-variant stock, live from Shopify. Edits write back to Shopify immediately.
        </p>
      </div>

      <Section title="Products" sub={`${filtered.length} of ${products.length} variant(s)`}>
        <input
          type="text"
          placeholder="Search product, variant, or SKU…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{
            width: "100%", background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "8px",
            padding: "8px 12px", color: "#101a33", fontSize: "13px", outline: "none", marginBottom: "14px",
          }}
        />

        {loading && <div style={{ color: "#8a94aa", fontSize: "13px", padding: "20px 0" }}>Loading live Shopify inventory…</div>}
        {loadError && <div style={{ color: "#dc2f4a", fontSize: "13px", padding: "10px 0" }}>{loadError}</div>}

        {!loading && !loadError && (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
              <thead>
                <tr style={{ borderBottom: "1px solid #e6e9f1", textAlign: "left" }}>
                  <th style={{ padding: "8px 6px", color: "#8a94aa", fontWeight: 600, fontSize: "11px" }}>Product</th>
                  <th style={{ padding: "8px 6px", color: "#8a94aa", fontWeight: 600, fontSize: "11px" }}>Variant</th>
                  <th style={{ padding: "8px 6px", color: "#8a94aa", fontWeight: 600, fontSize: "11px" }}>SKU</th>
                  <th style={{ padding: "8px 6px", color: "#8a94aa", fontWeight: 600, fontSize: "11px" }}>Status</th>
                  <th
                    onClick={toggleQtySort}
                    style={{ padding: "8px 6px", color: "#8a94aa", fontWeight: 600, fontSize: "11px", textAlign: "right", cursor: "pointer", userSelect: "none" }}
                    title="Sort by quantity"
                  >
                    Qty {qtySort === "asc" ? "▲" : qtySort === "desc" ? "▼" : <span style={{ opacity: 0.35 }}>↕</span>}
                  </th>
                  <th style={{ padding: "8px 6px", color: "#8a94aa", fontWeight: 600, fontSize: "11px" }}></th>
                  <th style={{ padding: "8px 6px", color: "#8a94aa", fontWeight: 600, fontSize: "11px", textAlign: "center" }}>Alert</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => {
                  const save = rowSave[row.variantId] ?? { state: "idle" as const };
                  const value = editedQty[row.variantId] ?? String(row.quantity);
                  const dirty = editedQty[row.variantId] !== undefined && Number(editedQty[row.variantId]) !== row.quantity;
                  return (
                    <tr key={row.variantId} style={{ borderBottom: "1px solid #f1f2f6" }}>
                      <td style={{ padding: "8px 6px", color: "#101a33" }}>{row.productTitle}</td>
                      <td style={{ padding: "8px 6px", color: "#4a5670" }}>{row.variantTitle}</td>
                      <td style={{ padding: "8px 6px", color: "#4a5670", fontFamily: "monospace", fontSize: "12px" }}>{row.sku || "—"}</td>
                      <td style={{ padding: "8px 6px", color: "#4a5670" }}>{row.status}</td>
                      <td style={{ padding: "8px 6px", textAlign: "right" }}>
                        <input
                          type="number"
                          min={0}
                          value={value}
                          onChange={(e) => setEditedQty((s) => ({ ...s, [row.variantId]: e.target.value }))}
                          style={{
                            width: "70px", background: row.quantity < 11 ? "rgba(220,38,38,0.06)" : "#f7f8fc",
                            border: `1px solid ${row.quantity < 11 ? "rgba(220,38,38,0.35)" : "#d6dbe6"}`,
                            borderRadius: "6px", padding: "5px 8px", color: "#101a33", fontSize: "13px",
                            outline: "none", textAlign: "right",
                          }}
                        />
                      </td>
                      <td style={{ padding: "8px 6px", whiteSpace: "nowrap" }}>
                        <button
                          onClick={() => saveQty(row)}
                          disabled={!dirty || save.state === "saving"}
                          style={{
                            padding: "5px 12px", borderRadius: "6px", border: "none",
                            background: !dirty ? "#e6e9f1" : save.state === "ok" ? "#0f9960" : "#4a54e1",
                            color: !dirty ? "#8a94aa" : "white", fontSize: "12px", fontWeight: 600,
                            cursor: !dirty || save.state === "saving" ? "default" : "pointer",
                          }}
                        >
                          {save.state === "saving" ? "Saving…" : save.state === "ok" ? "Saved ✓" : "Save"}
                        </button>
                        {save.state === "error" && (
                          <div style={{ color: "#dc2f4a", fontSize: "11px", marginTop: "3px", maxWidth: "160px" }}>{save.message}</div>
                        )}
                      </td>
                      <td style={{ padding: "8px 6px", textAlign: "center" }}>
                        <input
                          type="checkbox"
                          checked={row.alertSelected}
                          onChange={(e) => toggleAlert(row, e.target.checked)}
                          title="Alert when this variant's stock drops below 11"
                        />
                      </td>
                    </tr>
                  );
                })}
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={7} style={{ padding: "20px 6px", color: "#8a94aa", textAlign: "center" }}>No variants match your search.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section
        title="Low-stock & Meta-balance alerts"
        sub="WhatsApp numbers that receive alerts when a selected variant drops below 11 units, or the Meta Ads balance drops below ₹2,000"
      >
        <div style={{ display: "flex", gap: "8px", marginBottom: "12px", flexWrap: "wrap" }}>
          <input
            type="text"
            placeholder="91XXXXXXXXXX"
            value={newPhone}
            onChange={(e) => setNewPhone(e.target.value)}
            style={{ flex: "1 1 160px", background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "6px", padding: "6px 10px", color: "#101a33", fontSize: "12px", outline: "none" }}
          />
          <input
            type="text"
            placeholder="Label (optional)"
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            style={{ flex: "1 1 140px", background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "6px", padding: "6px 10px", color: "#101a33", fontSize: "12px", outline: "none" }}
          />
          <button
            onClick={addRecipient}
            disabled={addingRecipient || !newPhone.trim()}
            style={{ padding: "6px 14px", background: "#4a54e1", color: "white", border: "none", borderRadius: "6px", fontSize: "12px", fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" }}
          >
            Add number
          </button>
        </div>
        {recipientError && <div style={{ color: "#dc2f4a", fontSize: "12px", marginBottom: "10px" }}>{recipientError}</div>}

        {recipients.length === 0 ? (
          <div style={{ color: "#8a94aa", fontSize: "13px" }}>No recipient numbers configured yet — alerts will have nothing to send to.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            {recipients.map((r) => (
              <div key={r.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 12px", background: "#f7f8fc", border: "1px solid #e6e9f1", borderRadius: "8px" }}>
                <div>
                  <span style={{ fontSize: "13px", color: "#101a33", fontWeight: 600 }}>{r.display}</span>
                  {r.label && <span style={{ fontSize: "12px", color: "#8a94aa", marginLeft: "8px" }}>{r.label}</span>}
                </div>
                <button
                  onClick={() => removeRecipient(r.id)}
                  style={{ padding: "4px 10px", background: "transparent", border: "1px solid #e6e9f1", borderRadius: "6px", fontSize: "11px", color: "#dc2f4a", cursor: "pointer" }}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}

        <div style={{ marginTop: "14px", padding: "10px 12px", background: "#f7f8fc", border: "1px solid #e6e9f1", borderRadius: "8px", fontSize: "11px", color: "#8a94aa" }}>
          Alerts require an APPROVED WhatsApp template. Configure and approve <code>inventory_low_stock</code> and <code>meta_balance_low</code>
          {" "}under the WhatsApp module's Templates tab once they're created in Meta Business Manager.
        </div>
      </Section>
    </div>
  );
}
