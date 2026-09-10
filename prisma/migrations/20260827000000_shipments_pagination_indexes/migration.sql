-- Shipments tab server-side pagination (Zyvor, 2026-08-27)
-- Shipments tab moved from "load all rows, filter client-side" to a real
-- paginated + filtered SQL query joining Shipment/Order/OrderCall by
-- shopifyOrderName. Two gaps that query needs to stay index-backed:

-- Order.name was completely unindexed — it's the join key
-- (Shipment.shopifyOrderName = Order.name). App-level batched `in:` lookups
-- tolerated this; a real SQL JOIN for filtering needs it.
CREATE INDEX IF NOT EXISTS "Order_brand_name_idx" ON "Order"("brand", "name");

-- Courier multi-select filter had no dedicated index (status/orderDate/brand
-- were already covered by the 20260826120000 migration's composite indexes).
CREATE INDEX IF NOT EXISTS "Shipment_brand_provider_courier_idx" ON "Shipment"("brand", "provider", "courier");
