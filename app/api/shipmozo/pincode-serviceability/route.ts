import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { smPost, smOk, isShipmozoConfigured } from "../client";

// Check if delivery is serviceable between two pincodes. Every check is logged.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const { pickup_pincode, delivery_pincode } = await req.json();
  if (!pickup_pincode || !delivery_pincode) {
    return NextResponse.json({ error: "pickup_pincode and delivery_pincode required" }, { status: 400 });
  }
  const resp = await smPost<{ serviceable?: boolean }>("/pincode-serviceability", { pickup_pincode, delivery_pincode }, brand);
  if (!smOk(resp)) {
    return NextResponse.json({ error: resp.message ?? "serviceability check failed", raw: resp }, { status: 400 });
  }
  const serviceable = !!resp.data?.serviceable;
  await db.shipmozoPincodeCheck.create({
    data: { brand, pickupPincode: String(pickup_pincode), deliveryPincode: String(delivery_pincode), serviceable },
  });
  return NextResponse.json({ ok: true, serviceable, data: resp.data });
}
