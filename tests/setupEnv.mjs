import path from "node:path";

const dir = process.env.TEST_DB_DIR;
if (!dir) throw new Error("TEST_DB_DIR not set: run through tests/vitest.config.mjs");
process.env.PLATFORM_DATABASE_PATH = path.join(dir, "platform.db");
process.env.STORES_DATABASE_DIR = path.join(dir, "stores");
process.env.DATABASE_PATH = path.join(dir, "dev.db");
process.env.ZYVOR_DATABASE_PATH = path.join(dir, "zyvor.db");
process.env.TOWISH_DATABASE_PATH = path.join(dir, "towish.db");
process.env.MAILER_OUTBOX_DIR = path.join(dir, "outbox");
process.env.PUBLIC_APP_URL = "https://dash.test";
delete process.env.RESEND_API_KEY;
delete process.env.MAILER_SMTP_HOST;
process.env.BCRYPT_ROUNDS = "4";
