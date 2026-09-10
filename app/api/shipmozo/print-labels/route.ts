import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../client";
import { getPickupPendingSummary, generateGroupedThermalPdf } from "../print-labels";

// Live from the webparex panel every call — NOT our DB (the webparex internal
// id the bulk label endpoint needs isn't stored locally and isn't obtainable
// from any endpoint covering pickup-pending orders except this one).
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const dateFrom = req.nextUrl.searchParams.get("dateFrom") ?? undefined;
  const dateTo = req.nextUrl.searchParams.get("dateTo") ?? undefined;
  const result = await getPickupPendingSummary({ dateFrom, dateTo });
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error ?? "failed to load pickup-pending summary" }, { status: 502 });
  }
  return NextResponse.json({ ok: true, total: result.total, products: result.products, noId: result.noId });
}

function sse(obj: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(obj) + "\n");
}

export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const body = await req.json().catch(() => ({}));
  const dateFrom = typeof body?.dateFrom === "string" ? body.dateFrom : undefined;
  const dateTo = typeof body?.dateTo === "string" ? body.dateTo : undefined;
  const orderNames = Array.isArray(body?.orderNames) ? body.orderNames.filter((n: unknown): n is string => typeof n === "string") : undefined;

  const readable = new ReadableStream({
    async start(controller) {
      try {
        const result = await generateGroupedThermalPdf({
          store: brand, dateFrom, dateTo, selectedOrderNames: orderNames,
          onProgress: (done, total) => controller.enqueue(sse({ type: "progress", done, total })),
        });
        if (!result.ok) {
          controller.enqueue(sse({ type: "error", error: result.error ?? "generation failed" }));
        } else if (!result.pdfBytes) {
          controller.enqueue(sse({ type: "done", total: 0, labelCount: 0, products: [], noId: result.noId, failed: result.failed, sequence: result.sequence, pdfBase64: null }));
        } else {
          // Atomic printed-marking — ONLY for orders whose label actually
          // generated (result.succeeded), never for a noId/failed entry.
          // Also self-heals awbNumber/status on these rows, so a just-shipped
          // order that got labeled here shows correctly even if the Order
          // Management table's own live Refresh (Part 1) hasn't run since.
          const batch = new Date();
          for (const s of result.succeeded) {
            if (!s.order) continue;
            try {
              await db.shipment.updateMany({
                where: { brand, provider: "shipmozo", shopifyOrderName: s.order },
                data: {
                  labelPrintedAt: batch,
                  labelPrintedAwb: s.awb,
                  labelPrintBatch: batch.toISOString(),
                  awbNumber: s.awb ?? undefined,
                  status: "pickup_scheduled",
                  pickupScheduled: true,
                },
              });
            } catch (err) {
              console.error(`[print-labels] failed to mark labelPrintedAt for ${s.order}:`, err instanceof Error ? err.message : err);
            }
          }
          const pdfBase64 = Buffer.from(result.pdfBytes).toString("base64");
          controller.enqueue(sse({ type: "done", total: result.total, labelCount: result.labelCount, products: result.products, noId: result.noId, failed: result.failed, sequence: result.sequence, pdfBase64 }));
        }
      } catch (err) {
        controller.enqueue(sse({ type: "error", error: err instanceof Error ? err.message : String(err) }));
      } finally {
        controller.close();
      }
    },
  });

  return new Response(readable, {
    headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" },
  });
}
