import { NextRequest, NextResponse } from "next/server";
import { PDFDocument } from "pdf-lib";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../client";
import { getOrderLabelInvoice, resolveShimozoInternalId } from "../../order-management";
import { addThermalLabelPage } from "../../print-labels";

// Label action — webparex's A4 label-cum-invoice (mode "p1"), confirmed live
// 2026-08-25 to be the bordered Ship-To/AWB-barcode/Hsn-table/amount-in-words
// format (see order-management.ts's getOrderLabelInvoice for the capture
// detail). Replaces the old v1 get-order-label PNG for the Label button —
// that v1 route (/api/shipmozo/label/[awb]) is untouched, just no longer
// called from here.
//
// Fetches the PDF bytes server-side (not just the S3 URL) so the frontend
// gets a same-origin blob it can force-download via an <a download> click —
// a cross-origin `download` attribute on the raw S3 URL doesn't reliably
// force a save (that's why Manifest/Invoice still just window.open their
// URLs and accept the pop-up-tab behavior); this route exists specifically
// so Label does NOT have that problem.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }

  const { shipmentId } = await req.json().catch(() => ({}));
  const shipment = await db.shipment.findUnique({ where: { id: Number(shipmentId) } });
  if (!shipment || shipment.brand !== brand) {
    return NextResponse.json({ ok: false, error: "Shipment not found" }, { status: 404 });
  }

  let internalId: number | null;
  try {
    internalId = await resolveShimozoInternalId(db, shipment);
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
  if (!internalId) {
    return NextResponse.json({ ok: false, error: "Could not resolve this order's Shimozo internal id" }, { status: 400 });
  }

  try {
    const result = await getOrderLabelInvoice(internalId);
    if (!result.ok || !result.url) {
      return NextResponse.json({ ok: false, error: result.message || "Label generation returned no document URL — check server logs for the raw response shape." }, { status: 502 });
    }

    const pdfRes = await fetch(result.url);
    const buf = Buffer.from(await pdfRes.arrayBuffer());
    const isPdf = buf.length >= 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-";
    if (!pdfRes.ok || !isPdf) {
      return NextResponse.json({ ok: false, error: `Label document fetch returned ${pdfRes.ok ? "a non-PDF payload" : `HTTP ${pdfRes.status}`} — not falling back to the old PNG, check server logs.` }, { status: 502 });
    }

    // webparex's A4 mode:"p1" response only draws content in the upper-left
    // portion of the page — cropped + scaled to a full-bleed 4×6in thermal
    // page here (same helper the bulk path uses), matching the reference
    // non_common_labels.pdf sizing instead of a mostly-blank A4 sheet.
    const srcDoc = await PDFDocument.load(buf);
    const outDoc = await PDFDocument.create();
    await addThermalLabelPage(outDoc, srcDoc.getPage(0));
    const outBytes = await outDoc.save();

    // Mirrors the old v1 route's behavior exactly — only labelGeneratedAt
    // (the single-row Actions-menu "Label" marker), never labelPrintedAt/
    // labelPrintedAwb (those are exclusively the bulk print-run's fields,
    // per the schema comment — the single Label action never touched
    // printed-state before, so it still doesn't).
    await db.shipment.update({ where: { id: shipment.id }, data: { labelGeneratedAt: new Date() } });

    return NextResponse.json({ ok: true, pdfBase64: Buffer.from(outBytes).toString("base64") });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}
