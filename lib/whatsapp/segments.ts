import { getDb } from "../db";
import type { StoreId } from "../stores";

// Broadcast audiences resolved from the WaContact table.
export type Audience = "all" | "opted_in" | "buyers" | "prospects";

export interface SegmentDef {
  audience: Audience;
  vars?: Record<string, string>; // non-name template variable values
}

// Build the Prisma where-clause for an audience. Broadcasts are marketing, so
// opted-out contacts are always excluded regardless of audience.
function whereFor(brand: StoreId, audience: Audience) {
  const base = { brand, optedIn: true } as Record<string, unknown>;
  if (audience === "buyers") base.lastOrderAt = { not: null };
  if (audience === "prospects") base.lastOrderAt = null;
  // "all" and "opted_in" collapse to the same set (opted-in only).
  return base;
}

export async function segmentCount(brand: StoreId, audience: Audience): Promise<number> {
  return getDb(brand).waContact.count({ where: whereFor(brand, audience) });
}

export async function resolveSegment(brand: StoreId, audience: Audience, take = 5000) {
  return getDb(brand).waContact.findMany({ where: whereFor(brand, audience), take });
}

export const AUDIENCES: { key: Audience; label: string }[] = [
  { key: "opted_in", label: "All opted-in contacts" },
  { key: "buyers", label: "Past buyers" },
  { key: "prospects", label: "Never ordered" },
];
