import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const brand = await getActiveBrand();
  const db = getDb(brand);
  await db.expense.delete({ where: { id: parseInt(id, 10) } });
  return NextResponse.json({ ok: true });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const body = await req.json();
  const expense = await db.expense.update({
    where: { id: parseInt(id, 10) },
    data: {
      ...(body.date && { date: new Date(body.date) }),
      ...(body.category && { category: body.category }),
      ...(body.amount !== undefined && { amount: Number(body.amount) }),
      ...(body.paymentMethod && { paymentMethod: body.paymentMethod }),
      ...(body.notes !== undefined && { notes: body.notes }),
      ...(body.isRecurring !== undefined && { isRecurring: Boolean(body.isRecurring) }),
      ...(body.frequency !== undefined && { frequency: body.frequency }),
    },
  });
  return NextResponse.json(expense);
}
