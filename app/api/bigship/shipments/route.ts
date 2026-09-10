import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";

export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const shipments = await db.shipment.findMany({ where: { brand }, orderBy: { createdAt: "desc" } });

  const names = shipments.map((s) => s.shopifyOrderName).filter(Boolean) as string[];
  const orders = names.length
    ? await db.order.findMany({ where: { name: { in: names } }, select: { name: true, customerName: true } })
    : [];
  const nameMap = Object.fromEntries(orders.map((o) => [o.name, o.customerName]));

  const result = shipments
    .map((s) => ({
      ...s,
      customerName: s.shopifyOrderName ? (nameMap[s.shopifyOrderName] ?? null) : null,
    }))
    .sort((a, b) => {
      const na = parseInt(a.shopifyOrderName?.replace(/\D/g, "") ?? "0", 10);
      const nb = parseInt(b.shopifyOrderName?.replace(/\D/g, "") ?? "0", 10);
      return nb - na;
    });

  return NextResponse.json({ shipments: result });
}

export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const body = await req.json();
  const { bigshipOrderId, shopifyOrderName, awbNumber, courier, orderDate } = body;
  if (!bigshipOrderId) {
    return NextResponse.json({ error: "bigshipOrderId required" }, { status: 400 });
  }
  const shipment = await db.shipment.upsert({
    where: { bigshipOrderId },
    create: {
      brand,
      bigshipOrderId,
      shopifyOrderName: shopifyOrderName ?? null,
      awbNumber: awbNumber ?? null,
      courier: courier ?? null,
      orderDate: orderDate ? new Date(orderDate) : null,
    },
    update: {
      shopifyOrderName: shopifyOrderName ?? undefined,
      awbNumber: awbNumber ?? undefined,
      courier: courier ?? undefined,
      orderDate: orderDate ? new Date(orderDate) : undefined,
    },
  });
  return NextResponse.json({ shipment });
}

export async function DELETE(req: NextRequest) {
  const id = parseInt(req.nextUrl.searchParams.get("id") ?? "", 10);
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const brand = await getActiveBrand();
  const db = getDb(brand);
  await db.shipment.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
