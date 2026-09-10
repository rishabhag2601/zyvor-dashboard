import { NextRequest, NextResponse } from "next/server";
import { mainDb } from "@/lib/db";
import { getZyvorSessionUser } from "@/lib/zyvorSession";

// Shared journal — always mainDb, never brand-routed. Same log regardless of
// which brand's dashboard (Zyvor/Towish/Shukham) the request comes from.

export async function GET(req: NextRequest) {
  const search = req.nextUrl.searchParams.get("search")?.trim();
  const date = req.nextUrl.searchParams.get("date"); // exact "YYYY-MM-DD", for jump-to-date
  const before = req.nextUrl.searchParams.get("before"); // "YYYY-MM-DD", for pagination
  const limitDays = Number(req.nextUrl.searchParams.get("limitDays") ?? "0");

  const where: Record<string, unknown> = {};
  if (search) {
    where.body = { contains: search };
  }
  if (date) {
    where.date = date;
  } else if (before) {
    where.date = { lt: before };
  }

  const notes = await mainDb.workNote.findMany({
    where,
    orderBy: [{ date: "desc" }, { createdAt: "asc" }],
  });

  if (limitDays > 0) {
    const dates = [...new Set(notes.map((n) => n.date))].slice(0, limitDays);
    const dateSet = new Set(dates);
    return NextResponse.json(notes.filter((n) => dateSet.has(n.date)));
  }

  return NextResponse.json(notes);
}

export async function POST(req: NextRequest) {
  const body = await req.json();
  const { date, category, body: text } = body;

  if (!date || !["operational", "tech"].includes(category) || !text?.trim()) {
    return NextResponse.json({ error: "date, category (operational|tech), and body are required" }, { status: 400 });
  }

  const user = await getZyvorSessionUser().catch(() => null);

  const note = await mainDb.workNote.create({
    data: {
      date,
      category,
      body: text.trim(),
      author: user?.email ?? null,
    },
  });
  return NextResponse.json(note, { status: 201 });
}
