import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { platformDb } from "@/lib/platformDb";
import { applyStoreSchema } from "@/lib/storeSchema";
import { getDb } from "@/lib/db";
import { hashPassword } from "@/lib/zyvorAuth";
import { refreshStoreRegistry } from "@/lib/storeRegistry";
import { brandDbPath } from "@/lib/dbPaths";

// A signup store with its own DB and (optionally) an admin user.
export async function makeStore(id: string, status = "SETUP", admin?: { email: string; password: string }) {
  await platformDb.store.upsert({ where: { id }, create: { id, name: id.toUpperCase(), status, contactEmail: admin?.email }, update: { status } });
  if (!fs.existsSync(brandDbPath(id))) await applyStoreSchema(brandDbPath(id));
  if (admin) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (getDb(id) as any).zyvorUser.upsert({
      where: { email: admin.email },
      create: { email: admin.email, role: "admin", status: "active", passwordHash: await hashPassword(admin.password), modules: "[]" },
      update: {},
    });
    await platformDb.storeUserIndex.upsert({ where: { email_storeId: { email: admin.email, storeId: id } }, create: { email: admin.email, storeId: id }, update: {} });
  }
  await refreshStoreRegistry();
}

export async function makeLegacyUser(store: "zyvor" | "towish", email: string, password: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (getDb(store) as any).zyvorUser.upsert({
    where: { email },
    create: { email, role: "admin", status: "active", passwordHash: await hashPassword(password), modules: "[]" },
    update: {},
  });
}

export function req(url: string, init: { method?: string; body?: unknown; cookies?: Record<string, string>; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", host: "dash.test", "x-forwarded-for": "10.0.0.1", ...init.headers };
  if (init.cookies) headers.cookie = Object.entries(init.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
  return new NextRequest(new URL(url, "https://dash.test"), {
    method: init.method ?? (init.body ? "POST" : "GET"),
    headers,
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
}

export function setCookies(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of res.headers.getSetCookie()) {
    const [kv] = c.split(";");
    const i = kv.indexOf("=");
    out[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return out;
}

export function latestMail(): string {
  const dir = process.env.MAILER_OUTBOX_DIR!;
  const files = fs.readdirSync(dir).sort();
  return files.length ? fs.readFileSync(path.join(dir, files[files.length - 1]), "utf8") : "";
}
