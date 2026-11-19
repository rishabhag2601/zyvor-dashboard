import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { requireStoreInfo } from "@/lib/stores";
import { isShipmozoConfigured } from "../client";
import { buildPickList, buildPickListWorkbook } from "../pick-list";

// Pick List (Excel) export — same pickup-pending order set as Print Labels,
// but grouped by the task's single-piece-vs-multi-unit rule using local
// Order.lineItems (not webparex's row-level product fields). See
// app/api/shipmozo/pick-list.ts for the classification + workbook logic.
async function buildResponse(dateFrom: string | undefined, dateTo: string | undefined, selectedOrderNames: string[] | undefined) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const result = await buildPickList({ store: brand, dateFrom, dateTo, selectedOrderNames });
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error ?? "failed to build pick list" }, { status: 502 });
  }
  const buffer = await buildPickListWorkbook(result, requireStoreInfo(brand).name);
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="pick-list-${brand}-${new Date().toISOString().slice(0, 10)}.xlsx"`,
    },
  });
}

// GET kept unfiltered (all pickup-pending orders) for back-compat/direct hits.
export async function GET(req: NextRequest) {
  const dateFrom = req.nextUrl.searchParams.get("dateFrom") ?? undefined;
  const dateTo = req.nextUrl.searchParams.get("dateTo") ?? undefined;
  return buildResponse(dateFrom, dateTo, undefined);
}

// POST — Action-table checkbox selection narrows the export to just the
// ticked orders (orderNames = shopifyOrderName/ref_order_id, e.g. "#1940").
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const dateFrom = typeof body?.dateFrom === "string" ? body.dateFrom : undefined;
  const dateTo = typeof body?.dateTo === "string" ? body.dateTo : undefined;
  const orderNames = Array.isArray(body?.orderNames) ? body.orderNames.filter((n: unknown): n is string => typeof n === "string") : undefined;
  return buildResponse(dateFrom, dateTo, orderNames);
}
