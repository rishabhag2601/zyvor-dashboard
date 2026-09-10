import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";

export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const start = req.nextUrl.searchParams.get("start");
  const end = req.nextUrl.searchParams.get("end");
  const month = req.nextUrl.searchParams.get("month"); // legacy

  let where: Record<string, unknown> = { brand };
  if (start && end) {
    const endDate = new Date(end);
    endDate.setDate(endDate.getDate() + 1); // include end day
    where = { brand, date: { gte: new Date(start), lt: endDate } };
  } else if (month) {
    const [year, m] = month.split("-").map(Number);
    where = { brand, date: { gte: new Date(year, m - 1, 1), lt: new Date(year, m, 1) } };
  }

  const expenses = await db.expense.findMany({
    where,
    orderBy: { date: "desc" },
  });
  return NextResponse.json(expenses);
}

export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const body = await req.json();
  const expense = await db.expense.create({
    data: {
      brand,
      date: new Date(body.date),
      category: body.category,
      amount: Number(body.amount),
      paymentMethod: body.paymentMethod ?? "upi",
      notes: body.notes ?? null,
      isRecurring: Boolean(body.isRecurring),
      frequency: body.frequency ?? null,
    },
  });
  return NextResponse.json(expense, { status: 201 });
}
