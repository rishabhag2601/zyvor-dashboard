import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";

export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const entries = await db.bankEntry.findMany({ where: { brand }, orderBy: { date: "desc" }, take: 30 });
  return NextResponse.json(entries);
}

export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const body = await req.json();
  const entry = await db.bankEntry.create({
    data: {
      brand,
      date: new Date(body.date),
      balance: Number(body.balance),
      notes: body.notes ?? null,
    },
  });
  return NextResponse.json(entry, { status: 201 });
}
