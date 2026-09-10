import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../client";
import { fetchTicketConversation } from "../../ndr";

// Read-only ticket conversation lookup for the NDR chat modal. GET ?id=<numeric ticket id>.
// No POST here yet — the panel's reply/write endpoint hasn't been captured &
// confirmed (see the comment in ndr.ts above fetchTicketConversation).
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ ok: false, error: "id required" }, { status: 400 });
  try {
    const data = await fetchTicketConversation(id);
    return NextResponse.json(data);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, error: message }, { status: 502 });
  }
}
