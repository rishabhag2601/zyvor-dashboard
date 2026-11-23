import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { fetchShopifyOrders, isShopifyConfigured } from "@/lib/shopify";
import { upsertShopifyMetric } from "@/lib/dailyMetric";
import { toISTDate } from "@/lib/format";
import { getActiveBrand } from "@/lib/activeStore";
import { isLegacyStoreId, type StoreId } from "@/lib/stores";
import { importMetaDaily, importStoreOrders } from "@/lib/integrations";
import { extractScriptError } from "@/lib/scriptError";
import { exec } from "child_process";
import path from "path";

// Route Meta sync by the ACTIVE brand, not always "all towish+shukham" — this
// previously hardcoded meta-sync.mjs (the Claude-MCP path, whose META_ACCOUNTS
// map only has towish/shukham) regardless of which store's dashboard the
// button was clicked from. On the Zyvor dashboard that meant "Sync Live Data"
// silently synced towish/shukham and reported success (parts.length > 0 from
// the OTHER brands' rows), while Zyvor's own numbers never moved — a real
// silent-failure bug, found 2026-09-02. Zyvor's real ad account isn't
// MCP-queryable (see scripts/meta-sync-zyvor.mjs's own header comment), so it
// goes via direct Graph API with its own stored token instead — same branch
// app/api/sync/meta/route.ts already uses.
function spawnMetaSync(brand: StoreId): Promise<{ synced: number } | { error: string }> {
  return new Promise((resolve) => {
    const isZyvor = brand === "zyvor";
    const scriptPath = path.join(process.cwd(), "scripts", isZyvor ? "meta-sync-zyvor.mjs" : "meta-sync.mjs");
    const args = isZyvor ? "" : `"" "" ${brand}`;
    exec(
      `node ${JSON.stringify(scriptPath)} ${args}`,
      { timeout: 300_000, env: { ...process.env, HOME: "/home/ubuntu" }, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        try {
          const data = JSON.parse(stdout.trim());
          const totalSynced = (data.results ?? []).reduce(
            (s: number, r: { synced: number }) => s + (r.synced ?? 0), 0
          );
          resolve({ synced: totalSynced });
        } catch {
          // Surface the real failure (e.g. Meta's actual Graph API error from
          // stderr) instead of a generic "no valid JSON" — that error string
          // is exactly what pinpoints token/permission/account problems.
          resolve({ error: extractScriptError(stderr, error?.message) });
        }
      }
    );
  });
}

export async function POST() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const results: Record<string, unknown> = {};

  // Signup stores: orders from the platform picked at signup (Shopify or
  // WooCommerce, lib/integrations.ts importStoreOrders), then Meta.
  if (!isLegacyStoreId(brand)) {
    try {
      const n = await importStoreOrders(brand);
      results.orders = n === "not_connected" ? { skipped: "not connected yet (see the setup checklist)" } : n == null ? { error: "import failed — check the connection" } : { synced: n };
    } catch (err) {
      results.orders = { error: err instanceof Error ? err.message : String(err) };
    }
    try {
      const days = await importMetaDaily(brand, 7);
      results.meta = days == null ? { skipped: "Meta Ads not connected (or the import failed, see logs)" } : { synced: days };
    } catch (err) {
      results.meta = { error: err instanceof Error ? err.message : String(err) };
    }
    return NextResponse.json({ ok: true, results, syncedAt: new Date().toISOString() });
  }

  // ── Shopify (legacy stores) ───────────────────────────────────────────────
  try {
    if (isShopifyConfigured(brand)) {
      const orders = await fetchShopifyOrders(brand, 90);
      if (orders) {
        for (const o of orders) {
          await db.order.upsert({
            where: { id: o.id },
            create: {
              id: o.id, name: o.name, brand,
              createdAt: new Date(o.createdAt),
              customerName: o.customerName,
              phone: o.phone, email: o.email,
              totalPrice: o.totalPrice,
              financialStatus: o.financialStatus,
              fulfillmentStatus: o.fulfillmentStatus,
              lineItemCount: o.lineItemCount,
              lineItems: JSON.stringify(o.lineItems),
            },
            update: {
              brand,
              phone: o.phone ?? undefined, email: o.email ?? undefined,
              financialStatus: o.financialStatus,
              fulfillmentStatus: o.fulfillmentStatus,
              lineItemCount: o.lineItemCount,
              lineItems: JSON.stringify(o.lineItems),
              totalPrice: o.totalPrice,
            },
          });
        }

        // Recompute daily shopify metrics from this brand's real orders
        const allOrders = await db.order.findMany({
          where: { id: { startsWith: "gid://" }, brand },
        });
        const byDate: Record<string, { orders: number; revenue: number; quantity: number }> = {};
        for (const o of allOrders) {
          const d = toISTDate(o.createdAt.toISOString());
          if (!byDate[d]) byDate[d] = { orders: 0, revenue: 0, quantity: 0 };
          byDate[d].orders++;
          byDate[d].revenue += o.totalPrice;
          byDate[d].quantity += o.lineItemCount;
        }
        for (const [date, { orders: cnt, revenue, quantity }] of Object.entries(byDate)) {
          await upsertShopifyMetric(date, brand, cnt, revenue, quantity);
        }
        results.shopify = { synced: orders.length, brand };
      } else {
        results.shopify = { error: "fetch failed — check Shopify credentials" };
      }
    } else {
      results.shopify = { skipped: `no credentials for ${brand}` };
    }
  } catch (err) {
    results.shopify = { error: err instanceof Error ? err.message : String(err) };
  }

  // ── Meta — brand-routed, see spawnMetaSync ──────────────────────────────
  try {
    results.meta = await spawnMetaSync(brand);
  } catch (err) {
    results.meta = { error: err instanceof Error ? err.message : String(err) };
  }

  return NextResponse.json({ ok: true, results, syncedAt: new Date().toISOString() });
}
