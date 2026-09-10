import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../client";
import { getAvailableOrderTags, setOrderTags, resolveShimozoInternalId } from "../../order-management";

function parseOrderTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map(String) : [];
  } catch {
    return [];
  }
}

// Available tags come live from webparex (the only source — no local table
// of them). Current tags come from our own already-synced Shipment.orderTags
// (tag NAMES, not ids) — no extra API call needed just to know what's
// already on the order. Names are matched case-insensitively against the
// available list to resolve their tag_ids for the merge-on-save step;
// anything that doesn't match is reported as unresolved (can't be
// round-tripped back to webparex as an id, so it'd be silently dropped on
// save otherwise — surfaced instead of hidden).
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const shipmentId = Number(req.nextUrl.searchParams.get("shipmentId"));
  const shipment = shipmentId ? await db.shipment.findUnique({ where: { id: shipmentId } }) : null;
  if (shipmentId && (!shipment || shipment.brand !== brand)) {
    return NextResponse.json({ ok: false, error: "Shipment not found" }, { status: 404 });
  }

  try {
    const { ok, tags } = await getAvailableOrderTags();
    const currentNames = shipment ? parseOrderTags(shipment.orderTags) : [];
    const byNameLower = new Map(tags.map((t) => [t.name.toLowerCase(), t]));
    const currentTagIds: string[] = [];
    const unresolvedNames: string[] = [];
    for (const name of currentNames) {
      const match = byNameLower.get(name.toLowerCase());
      if (match) currentTagIds.push(match.id);
      else unresolvedNames.push(name);
    }
    return NextResponse.json({ ok, availableTags: tags, currentTagIds, currentTagNames: currentNames, unresolvedNames });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}

// Save — body carries the FULL merged tag_ids (existing + newly added, per
// webparex's own contract: it replaces, not appends) plus the matching
// tagNames (frontend already has them from the GET step's availableTags) so
// this can update the local Shipment.orderTags cache directly — a targeted
// single-row write, not a full sync, to keep the row's tag badges in sync
// immediately.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const { shipmentId, tagIds, tagNames } = await req.json().catch(() => ({}));
  const shipment = await db.shipment.findUnique({ where: { id: Number(shipmentId) } });
  if (!shipment || shipment.brand !== brand) {
    return NextResponse.json({ ok: false, error: "Shipment not found" }, { status: 404 });
  }
  if (!Array.isArray(tagIds)) {
    return NextResponse.json({ ok: false, error: "tagIds array required" }, { status: 400 });
  }

  let internalId: number | null;
  try {
    internalId = await resolveShimozoInternalId(db, shipment);
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
  if (!internalId) {
    return NextResponse.json({ ok: false, error: "Could not resolve this order's Shimozo internal id — not found in a targeted panel lookup." }, { status: 400 });
  }

  try {
    const result = await setOrderTags(internalId, tagIds.map(String));
    if (result.ok) {
      await db.shipment.update({
        where: { id: shipment.id },
        data: { orderTags: JSON.stringify(Array.isArray(tagNames) ? tagNames : []) },
      });
    }
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}
