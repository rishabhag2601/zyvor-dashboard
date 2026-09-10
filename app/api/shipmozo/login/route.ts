import { NextRequest, NextResponse } from "next/server";
// Writes legacy un-prefixed Setting keys (towish-only) — mainDb, Setting is never brand-routed.
import { mainDb as db } from "@/lib/db";
import { smLogin, smOk } from "../client";

// Utility: exchange Shipmozo panel username/password for the public/private key
// pair, then persist the keys to Settings so the rest of the app can use them.
export async function POST(req: NextRequest) {
  const { username, password } = await req.json();
  if (!username || !password) {
    return NextResponse.json({ error: "username and password required" }, { status: 400 });
  }
  const resp = await smLogin(username, password);
  if (!smOk(resp)) {
    return NextResponse.json({ error: resp.message ?? "login failed" }, { status: 401 });
  }
  const entry = Array.isArray(resp.data) ? resp.data[0] : resp.data;
  const publicKey = entry?.public_key;
  const privateKey = entry?.private_key;
  if (!publicKey || !privateKey) {
    return NextResponse.json({ error: "no keys in login response", raw: resp }, { status: 502 });
  }
  await db.setting.upsert({ where: { key: "shipmozo_public_key" }, create: { key: "shipmozo_public_key", value: publicKey }, update: { value: publicKey } });
  await db.setting.upsert({ where: { key: "shipmozo_private_key" }, create: { key: "shipmozo_private_key", value: privateKey }, update: { value: privateKey } });
  if (entry?.name) {
    await db.setting.upsert({ where: { key: "shipmozo_account_name" }, create: { key: "shipmozo_account_name", value: entry.name }, update: { value: entry.name } });
  }
  return NextResponse.json({ ok: true, name: entry?.name ?? null });
}
