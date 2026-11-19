import path from "node:path";
import { PrismaClient as PlatformClient } from "./generated/platform";
import { createPrismaClient, openResilientClient } from "./db";

// Platform DB (prisma/platform.db): store registry, platform users, onboarding
// steps, audit log. See prisma/platform.prisma. Server-only.
export type { PlatformClient };

declare global {
  // eslint-disable-next-line no-var
  var __prismaPlatform: PlatformClient | undefined;
}

export function platformDbPath(): string {
  return process.env.PLATFORM_DATABASE_PATH ?? path.join(process.cwd(), "prisma", "platform.db");
}

export const platformDb: PlatformClient =
  globalThis.__prismaPlatform ??
  (globalThis.__prismaPlatform = openResilientClient<PlatformClient>("platform", () =>
    createPrismaClient(platformDbPath(), PlatformClient) as unknown as PlatformClient,
  ));

export async function audit(actor: string, action: string, storeId: string | null, detail?: unknown): Promise<void> {
  await platformDb.auditLog.create({
    data: { actor, action, storeId, detail: detail === undefined ? null : JSON.stringify(detail) },
  });
}
