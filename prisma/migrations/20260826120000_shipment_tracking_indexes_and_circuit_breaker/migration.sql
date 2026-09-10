-- Blueprint fixes 3a + 3c (Zyvor, 2026-08-26)
-- 3a: ShipmentTrackingEvent has 28,692 rows with no index beyond the PK.
-- NDR/RTO reason lookups and the chat agent's getOrderTimeline filter by
-- brand+orderId or brand+awbNumber.
CREATE INDEX IF NOT EXISTS "ShipmentTrackingEvent_brand_orderId_idx" ON "ShipmentTrackingEvent"("brand", "orderId");
CREATE INDEX IF NOT EXISTS "ShipmentTrackingEvent_brand_awbNumber_idx" ON "ShipmentTrackingEvent"("brand", "awbNumber");

-- 3c: circuit breaker for track-order polling (sync-zyvor.mjs). Consecutive
-- failure counter + broken flag so a permanently-failing AWB stops being
-- retried forever.
ALTER TABLE "Shipment" ADD COLUMN "trackingFailedCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Shipment" ADD COLUMN "trackingBroken" BOOLEAN NOT NULL DEFAULT false;
