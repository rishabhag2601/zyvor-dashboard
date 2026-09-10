#!/usr/bin/env node
// Seeds the first Zyvor admin account. Admin-controlled creation only — there
// is no public self-registration and no hardcoded default password; you must
// supply real credentials every time this is run.
//
// Usage:
//   node scripts/seed-zyvor-admin.mjs --email admin@zyvor.fashion --password 'a-strong-password'
//   (or) ZYVOR_ADMIN_EMAIL=... ZYVOR_ADMIN_PASSWORD=... node scripts/seed-zyvor-admin.mjs
//
// Refuses to run if an active admin already exists — at that point, use the
// System Users module (as that admin) to create further accounts instead of
// reseeding. Pass --force to seed another admin anyway (e.g. recovering from
// every admin being disabled/deleted).
import { createClient } from "@libsql/client";
import bcrypt from "bcryptjs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { config } from "dotenv";

const __dir = dirname(fileURLToPath(import.meta.url));
config({ path: join(__dir, "../.env.local"), quiet: true });

const ZYVOR_DB_PATH = process.env.ZYVOR_DATABASE_PATH ?? join(__dir, "../prisma/zyvor.db");

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

const email = (argValue("--email") ?? process.env.ZYVOR_ADMIN_EMAIL ?? "").trim().toLowerCase();
const password = argValue("--password") ?? process.env.ZYVOR_ADMIN_PASSWORD ?? "";
const force = process.argv.includes("--force");

const ALL_MODULE_KEYS = [
  "today", "pnl", "meta", "shipping", "inventory", "expenses",
  "content", "prompt", "whatsapp", "settings", "system-users",
];

if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error("Refusing: provide a valid email via --email or ZYVOR_ADMIN_EMAIL.");
  process.exit(1);
}
if (password.length < 8) {
  console.error("Refusing: password must be at least 8 characters (via --password or ZYVOR_ADMIN_PASSWORD).");
  process.exit(1);
}

const client = createClient({ url: `file:${ZYVOR_DB_PATH}` });

const existingAdmins = await client.execute({
  sql: "SELECT COUNT(*) as n FROM ZyvorUser WHERE role = 'admin' AND status = 'active'",
  args: [],
});
const adminCount = Number(existingAdmins.rows[0].n);

if (adminCount > 0 && !force) {
  console.error(
    `Refusing: ${adminCount} active admin(s) already exist. Log in and use System Users to create ` +
    `more accounts, or pass --force to seed another admin anyway.`
  );
  process.exit(1);
}

const existingEmail = await client.execute({ sql: "SELECT id FROM ZyvorUser WHERE email = ?", args: [email] });
if (existingEmail.rows.length > 0) {
  console.error(`Refusing: a user with email ${email} already exists.`);
  process.exit(1);
}

const passwordHash = await bcrypt.hash(password, 12);
const now = new Date().toISOString();

await client.execute({
  sql: `INSERT INTO ZyvorUser (email, passwordHash, role, status, modules, createdAt, updatedAt)
        VALUES (?, ?, 'admin', 'active', ?, ?, ?)`,
  args: [email, passwordHash, JSON.stringify(ALL_MODULE_KEYS), now, now],
});

console.log(`Zyvor admin created: ${email}`);
console.log(`Log in at /zyvor-login (or app.towish.in → select Zyvor → the new login page).`);
