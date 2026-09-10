const BASE = "https://api.bigship.direct";

let token: string | null = null;
let expiry: Date | null = null;

interface BigshipCreds { username: string; password: string; access_key: string; }

async function getCreds(): Promise<BigshipCreds | null> {
  if (process.env.BIGSHIP_USERNAME && process.env.BIGSHIP_PASSWORD && process.env.BIGSHIP_ACCESS_KEY) {
    return {
      username: process.env.BIGSHIP_USERNAME,
      password: process.env.BIGSHIP_PASSWORD,
      access_key: process.env.BIGSHIP_ACCESS_KEY,
    };
  }
  try {
    const { mainDb: db } = await import("../../../lib/db");
    const [u, p, k] = await Promise.all([
      db.setting.findUnique({ where: { key: "bigship_username" } }),
      db.setting.findUnique({ where: { key: "bigship_password" } }),
      db.setting.findUnique({ where: { key: "bigship_access_key" } }),
    ]);
    if (u?.value && p?.value && k?.value) {
      return { username: u.value, password: p.value, access_key: k.value };
    }
  } catch {}
  return null;
}

export async function isBigshipConfigured(): Promise<boolean> {
  return !!(await getCreds());
}

async function auth(): Promise<string> {
  if (token && expiry && expiry > new Date(Date.now() + 60_000)) return token;
  const creds = await getCreds();
  if (!creds) throw new Error("Bigship credentials not configured");
  const res = await fetch(`${BASE}/api/outbound/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(creds),
  });
  const json = await res.json();
  if (!json.status) throw new Error(json.message ?? "Bigship login failed");
  token = json.data.token;
  expiry = new Date(json.data.tokenExpiringAt);
  return token!;
}

export async function bsGet(path: string, body?: object) {
  const t = await auth();
  const opts: RequestInit = {
    method: "GET",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t}` },
  };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(`${BASE}${path}`, opts);
  return res.json();
}

export async function bsPost(path: string, body: object) {
  const t = await auth();
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t}` },
    body: JSON.stringify(body),
  });
  return res.json();
}
