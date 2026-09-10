import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { smGet, smPost, smOk, isShipmozoConfigured } from "../client";

interface SmWarehouse {
  id: number | string;
  default?: string;
  address_title?: string;
  name?: string;
  email?: string;
  phone?: string;
  alt_phone?: string;
  address_line_one?: string;
  address_line_two?: string;
  pincode?: string;
  city?: string;
  state?: string;
  country?: string;
  status?: string;
}

// GET — fetch live warehouses from Shipmozo, cache them, return the cache.
// Falls back to cached rows if Shipmozo is unreachable.
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (await isShipmozoConfigured(brand)) {
    try {
      const resp = await smGet<SmWarehouse[]>("/get-warehouses", brand);
      if (smOk(resp) && Array.isArray(resp.data)) {
        for (const w of resp.data) {
          const shipmozoId = String(w.id);
          await db.warehouse.upsert({
            where: { brand_shipmozoId: { brand, shipmozoId } },
            create: {
              brand, shipmozoId,
              addressTitle: w.address_title ?? "",
              name: w.name ?? null, email: w.email ?? null,
              phone: w.phone ?? null, altPhone: w.alt_phone ?? null,
              addressLineOne: w.address_line_one ?? "", addressLineTwo: w.address_line_two ?? null,
              pincode: w.pincode ?? "", city: w.city ?? null, state: w.state ?? null, country: w.country ?? null,
              isDefault: w.default === "YES", status: w.status ?? "ACTIVE",
            },
            update: {
              addressTitle: w.address_title ?? "",
              name: w.name ?? null, email: w.email ?? null,
              phone: w.phone ?? null, altPhone: w.alt_phone ?? null,
              addressLineOne: w.address_line_one ?? "", addressLineTwo: w.address_line_two ?? null,
              pincode: w.pincode ?? "", city: w.city ?? null, state: w.state ?? null, country: w.country ?? null,
              isDefault: w.default === "YES", status: w.status ?? "ACTIVE",
            },
          });
        }
      }
    } catch {
      // ignore — serve cache below
    }
  }
  const warehouses = await db.warehouse.findMany({ where: { brand }, orderBy: [{ isDefault: "desc" }, { addressTitle: "asc" }] });
  return NextResponse.json({ warehouses });
}

// POST — create a new warehouse (Create-Warehouse API), then cache it.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const body = await req.json();
  if (!body.address_title || !body.address_line_one || !body.pin_code) {
    return NextResponse.json({ error: "address_title, address_line_one, pin_code required" }, { status: 400 });
  }
  const resp = await smPost<{ warehouse_id?: string }>("/create-warehouse", body, brand);
  if (!smOk(resp)) {
    return NextResponse.json({ error: resp.message ?? "create-warehouse failed", raw: resp }, { status: 400 });
  }
  const shipmozoId = String(resp.data?.warehouse_id ?? "");
  if (shipmozoId) {
    await db.warehouse.upsert({
      where: { brand_shipmozoId: { brand, shipmozoId } },
      create: {
        brand, shipmozoId,
        addressTitle: body.address_title, name: body.name ?? null, email: body.email ?? null,
        phone: body.phone ? String(body.phone) : null, altPhone: body.alternate_phone ? String(body.alternate_phone) : null,
        addressLineOne: body.address_line_one, addressLineTwo: body.address_line_two ?? null,
        pincode: String(body.pin_code),
      },
      update: { addressTitle: body.address_title },
    });
  }
  return NextResponse.json({ ok: true, warehouseId: shipmozoId });
}

// PUT — assign/update the warehouse on an existing order (Update-Warehouse API).
export async function PUT(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const { order_id, warehouse_id } = await req.json();
  if (!order_id || warehouse_id == null) {
    return NextResponse.json({ error: "order_id and warehouse_id required" }, { status: 400 });
  }
  const resp = await smPost("/order/update-warehouse", { order_id, warehouse_id }, brand);
  if (!smOk(resp)) {
    return NextResponse.json({ error: resp.message ?? "update-warehouse failed", raw: resp }, { status: 400 });
  }
  await db.shipment.updateMany({ where: { orderId: order_id }, data: { warehouseId: String(warehouse_id) } });
  return NextResponse.json({ ok: true, data: resp.data });
}
