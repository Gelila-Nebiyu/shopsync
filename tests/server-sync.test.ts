import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleSync, SyncValidationError } from "@/server/sync-service";
import { stockByProduct } from "@/lib/merge";
import { adjustOp, createTestDb, product, saleOp, upsertOp, v } from "./helpers";

let db: Awaited<ReturnType<typeof createTestDb>>;

beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.raw.exec("TRUNCATE products, sales, sale_items, stock_movements, change_log, devices RESTART IDENTITY CASCADE");
});

const sync = (ops: unknown[] = [], cursor = 0, pageSize?: number) =>
  handleSync(db, { deviceId: "dev-a", cursor, ops }, { pageSize });

describe("server sync: products (last-writer-wins)", () => {
  it("stores a product and returns it in the pull", async () => {
    const p = product();
    const res = await sync([upsertOp(p)]);
    expect(res.acked).toHaveLength(1);
    expect(res.rejected).toEqual([]);
    expect(res.changes.products).toEqual([p]);
    expect(res.cursor).toBeGreaterThan(0);
  });

  it("is idempotent: re-sending the same op changes nothing and logs nothing new", async () => {
    const op = upsertOp(product());
    const first = await sync([op]);
    const second = await sync([op], first.cursor);
    expect(second.acked).toEqual([op.id]);
    expect(second.changes.products).toEqual([]);
    expect(second.cursor).toBe(first.cursor);
  });

  it("keeps the newer version when an older edit arrives late", async () => {
    const base = product({ version: v(1000) });
    await sync([upsertOp(base)]);
    await sync([upsertOp({ ...base, name: "Edited on phone B", version: v(3000, "bbbbbbbb") })]);
    // Phone A was offline and only now delivers an edit made at time 2000
    await sync([upsertOp({ ...base, name: "Edited on phone A", version: v(2000, "aaaaaaaa") })]);
    const all = await sync([], 0);
    expect(all.changes.products).toHaveLength(1);
    expect(all.changes.products[0]?.name).toBe("Edited on phone B");
  });

  it("breaks exact-time ties deterministically by device id", async () => {
    const base = product();
    await sync([upsertOp({ ...base, name: "from a", version: v(5000, "aaaaaaaa") })]);
    await sync([upsertOp({ ...base, name: "from b", version: v(5000, "bbbbbbbb") })]);
    const all = await sync([], 0);
    expect(all.changes.products[0]?.name).toBe("from b");
  });

  it("propagates soft deletes like any other edit", async () => {
    const base = product();
    await sync([upsertOp(base)]);
    await sync([upsertOp({ ...base, deleted: true, version: v(2000) })]);
    const all = await sync([], 0);
    expect(all.changes.products[0]?.deleted).toBe(true);
  });
});

describe("server sync: stock ledger and sales", () => {
  it("turns a sale into a stock movement and keeps the ledger summable", async () => {
    const p = product();
    const res = await sync([upsertOp(p), adjustOp(p.id, 10), saleOp(p, 3)]);
    expect(res.rejected).toEqual([]);
    expect(res.changes.sales).toHaveLength(1);
    expect(res.changes.sales[0]?.totalCents).toBe(p.priceCents * 3);
    expect(stockByProduct(res.changes.movements).get(p.id)).toBe(7);
  });

  it("does not double-count a sale that is re-sent after a lost response", async () => {
    const p = product();
    const sale = saleOp(p, 2);
    await sync([upsertOp(p), adjustOp(p.id, 5), sale]);
    const retry = await sync([sale]); // the client never saw the ack and retries
    expect(retry.acked).toEqual([sale.id]); // acknowledged cleanly...
    expect(retry.rejected).toEqual([]); // ...not treated as an error
    const all = await sync([], 0);
    expect(all.changes.sales).toHaveLength(1);
    expect(stockByProduct(all.changes.movements).get(p.id)).toBe(3);
  });

  it("lets stock go negative when two devices oversell (surfaced, not hidden)", async () => {
    const p = product();
    await sync([upsertOp(p), adjustOp(p.id, 1)]);
    await sync([saleOp(p, 1)]);
    await sync([saleOp(p, 1)]);
    const all = await sync([], 0);
    expect(stockByProduct(all.changes.movements).get(p.id)).toBe(-1);
  });

  it("rejects a sale whose total does not match its lines, without blocking other ops", async () => {
    const p = product();
    const bad = saleOp(p, 2, { totalCents: 1 });
    const good = adjustOp(p.id, 4);
    const res = await sync([upsertOp(p), bad, good]);
    expect(res.rejected).toEqual([{ id: bad.id, reason: expect.stringContaining("total") }]);
    expect(res.acked).toContain(good.id);
    expect(res.changes.sales).toEqual([]);
  });

  it("rejects operations that reference an unknown product, and leaves no partial data behind", async () => {
    const ghost = product();
    const sale = saleOp(ghost, 1); // product never pushed
    const res = await sync([sale]);
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected[0]?.id).toBe(sale.id);
    expect(res.changes.sales).toEqual([]);
    expect(res.changes.movements).toEqual([]);
  });

  it("refuses direct pushes of sale-reason movements", async () => {
    const p = product();
    const forged = adjustOp(p.id, -5);
    if (forged.type === "stock.adjust") forged.movement.reason = "sale";
    const res = await sync([upsertOp(p), forged]);
    expect(res.rejected[0]?.id).toBe(forged.id);
  });

  it("rejects malformed operations individually", async () => {
    const p = product();
    const res = await sync([{ id: "junk", type: "nope" }, upsertOp(p)]);
    expect(res.rejected).toEqual([{ id: "junk", reason: expect.stringContaining("invalid operation") }]);
    expect(res.acked).toHaveLength(1);
  });
});

describe("server sync: cursor and paging", () => {
  it("returns only changes after the cursor", async () => {
    const a = product({ name: "A" });
    const first = await sync([upsertOp(a)]);
    const b = product({ name: "B" });
    const second = await sync([upsertOp(b)], first.cursor);
    expect(second.changes.products.map((p) => p.name)).toEqual(["B"]);
  });

  it("pages through large change sets without skipping anything", async () => {
    const products = Array.from({ length: 7 }, (_, i) => product({ name: `P${i}` }));
    await sync(products.map(upsertOp));

    const seen: string[] = [];
    let cursor = 0;
    let pages = 0;
    for (;;) {
      const res = await sync([], cursor, 3);
      seen.push(...res.changes.products.map((p) => p.name));
      cursor = res.cursor;
      pages++;
      if (!res.hasMore) break;
    }
    expect(pages).toBe(3);
    expect(seen.sort()).toEqual(products.map((p) => p.name).sort());
  });

  it("restarts from zero when a device cursor is ahead of the server (restored backup)", async () => {
    const p = product();
    await sync([upsertOp(p)]);
    const res = await sync([], 9999);
    expect(res.changes.products).toHaveLength(1);
  });

  it("rejects a malformed request envelope", async () => {
    await expect(handleSync(db, { deviceId: "", cursor: -1, ops: "x" })).rejects.toBeInstanceOf(SyncValidationError);
  });
});
