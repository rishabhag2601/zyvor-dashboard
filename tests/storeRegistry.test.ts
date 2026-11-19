import fs from "node:fs";
import path from "node:path";
import { platformDb } from "@/lib/platformDb";
import { getDb, UnknownStoreDbError } from "@/lib/db";
import { refreshStoreRegistry, getStore, getStoreStatus, listStores } from "@/lib/storeRegistry";
import { isStoreId, storeInfo } from "@/lib/stores";
import { getCourierProviderName } from "@/lib/courierProvider";

describe("store registry", () => {
  beforeAll(async () => {
    await refreshStoreRegistry();
  });

  it("seeds the three legacy stores as LIVE", async () => {
    const rows = await platformDb.store.findMany({ where: { legacy: true }, orderBy: { id: "asc" } });
    expect(rows.map((r) => [r.id, r.status, r.legacy])).toEqual([
      ["shukham", "LIVE", true],
      ["towish", "LIVE", true],
      ["zyvor", "LIVE", true],
    ]);
  });

  it("knows a SETUP store after a refresh, but not a NEW one", async () => {
    await platformDb.store.create({ data: { id: "acme-test", name: "Acme", status: "SETUP", courierProvider: "shiprocket" } });
    await platformDb.store.create({ data: { id: "half-done", name: "Half", status: "NEW" } });
    await refreshStoreRegistry();
    expect(isStoreId("acme-test")).toBe(true);
    expect(isStoreId("half-done")).toBe(false);
    expect((await getStore("acme-test"))?.status).toBe("SETUP");
    expect(await getStore("half-done")).toBe(null);
    expect(storeInfo("acme-test")?.name).toBe("Acme");
    expect(getCourierProviderName("acme-test")).toBe("Shiprocket");
    expect(getCourierProviderName("zyvor")).toBe("Shipmozo");
    const ids = (await listStores()).map((s) => s.id);
    expect(ids.slice(0, 3)).toEqual(["towish", "shukham", "zyvor"]);
    expect(ids).toContain("acme-test");
    expect(ids).not.toContain("half-done");
  });

  it("treats legacy stores as LIVE even if their row says otherwise", async () => {
    await platformDb.store.update({ where: { id: "zyvor" }, data: { status: "PAUSED" } });
    await refreshStoreRegistry();
    expect(await getStoreStatus("zyvor")).toBe("LIVE");
    expect(await getStoreStatus("acme-test")).toBe("SETUP");
    expect(await getStoreStatus("nope")).toBe(null);
    await platformDb.store.update({ where: { id: "zyvor" }, data: { status: "LIVE" } });
  });
});

describe("getDb", () => {
  it("throws for a store without a provisioned DB instead of falling back to dev.db", () => {
    expect(() => getDb("acme-test")).toThrow(UnknownStoreDbError);
    expect(() => getDb("../zyvor")).toThrow(UnknownStoreDbError);
  });

  it("opens prisma/stores/<id>.db for a provisioned store", async () => {
    const file = path.join(process.env.STORES_DATABASE_DIR!, "acme-test.db");
    fs.writeFileSync(file, "");
    const db = getDb("acme-test");
    const rows = await db.$queryRawUnsafe<{ file: string }[]>("PRAGMA database_list");
    expect(rows[0].file).toBe(file);
  });
});
