// One-time links (email verification, password reset). The raw token only
// ever exists in the mail; the DB keeps its SHA-256.
import { createHash, randomBytes } from "node:crypto";
import { platformDb } from "./platformDb";

export type TokenKind = "verify_email" | "reset_password" | "platform_reset";

const sha = (t: string) => createHash("sha256").update(t).digest("hex");

export async function issueToken(kind: TokenKind, email: string, storeId: string | null, ttlMs: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await platformDb.authToken.create({
    data: { tokenHash: sha(token), kind, email, storeId, expiresAt: new Date(Date.now() + ttlMs) },
  });
  return token;
}

// Marks the token used and returns it, or null if unknown, used or expired.
export async function consumeToken(kind: TokenKind, token: string) {
  if (!token || token.length > 200) return null;
  const row = await platformDb.authToken.findUnique({ where: { tokenHash: sha(token) } });
  if (!row || row.kind !== kind || row.usedAt || row.expiresAt.getTime() < Date.now()) return null;
  const { count } = await platformDb.authToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
  return count === 1 ? row : null; // lost a race with a second click
}
