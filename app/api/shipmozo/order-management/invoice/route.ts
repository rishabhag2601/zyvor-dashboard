import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../client";
import { getOrderInvoice } from "../../order-management";

// Step 2 of the Invoice action — takes the internalId resolved by
// invoice-products (avoids re-resolving) plus the user-edited HSN/GST per
// product, and generates the invoice.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const { internalId, products } = await req.json().catch(() => ({}));
  const id = Number(internalId);
  if (!id || !Array.isArray(products) || products.length === 0) {
    return NextResponse.json({ ok: false, error: "internalId and a non-empty products array are required" }, { status: 400 });
  }

  try {
    const result = await getOrderInvoice(
      id,
      products.map((p: { id: number | string; hsn?: string; gst?: string }) => ({ id: p.id, hsn: p.hsn ?? "", gst: p.gst ?? "3" }))
    );
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}
