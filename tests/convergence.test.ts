import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LocalStore, StoreError } from "@/lib/client/local-store";
import { SyncEngine, TransportError, type Transport } from "@/lib/client/sync-engine";
import { handleSync } from "@/server/sync-service";
import type { SyncRequest, SyncResponse } from "@/lib/models";
import { createTestDb, uid } from "./helpers";

let db: Awaited<ReturnType<typeof createTestDb>>;
const open: LocalStore[] = [];

beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.raw.exec("TRUNCATE products, sales, sale_items, stock_movements, change_log, devices RESTART IDENTITY CASCADE");
});
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});

/** Talks to the real sync service, with a JSON round trip to mimic the wire. */
const direct: Transport = {
  sync: (req: SyncRequest) => handleSync(db, JSON.parse(JSON.stringify(req))),
};

interface Device {
  store: LocalStore;
  engine: SyncEngine;
  clock: { t: number };
}

async function device(deviceId: string, startMs: number, transport: Transport = direct, name = uid("db")): Promise<Device> {
  const clock = { t: startMs };
  const store = await LocalStore.open({ name, deviceId, now: () => clock.t });
  open.push(store);
  return { store, engine: new SyncEngine(store, transport), clock };
}

const base = { sku: "", unit: "pcs", lowStockAt: 2 };

describe("offline-first behaviour", () => {
  it("keeps queued work across an app restart and delivers it later", async () => {
    const name = uid("db");
    const first = await device("aaaaaaaa", 1_700_000_000_000, direct, name);
    await first.store.saveProduct({ ...base, name: "Soap", priceCents: 2500, initialStock: 12 });
    expect(await first.store.pendingCount()).toBe(2); // product + opening stock
    first.store.close();
    open.splice(open.indexOf(first.store), 1);

    const reopened = await device("ignored", 1_700_000_001_000, direct, name);
    expect(reopened.store.deviceId).toBe("aaaaaaaa"); // identity survives restarts
    expect(await reopened.store.pendingCount()).toBe(2);

    const result = await reopened.engine.syncNow();
    expect(result).toMatchObject({ ok: true, pushed: 2 });
    expect(await reopened.store.pendingCount()).toBe(0);
    const serverView = await handleSync(db, { deviceId: "probe", cursor: 0, ops: [] });
    expect(serverView.changes.products.map((p) => p.name)).toEqual(["Soap"]);
  });

  it("stays usable and queues writes while the server is unreachable", async () => {
    const down: Transport = {
      sync: async () => {
        throw new TransportError("no network", "offline");
      },
    };
    const a = await device("aaaaaaaa", 1_700_000_000_000, down);
    const soap = await a.store.saveProduct({ ...base, name: "Soap", priceCents: 2500, initialStock: 5 });
    await a.store.recordSale([{ productId: soap.id, qty: 2 }]);

    const result = await a.engine.syncNow();
    expect(result.ok).toBe(false);
    expect(a.engine.state).toBe("offline");
    expect(await a.store.pendingCount()).toBe(3);

    const snap = await a.store.loadSnapshot();
    expect(snap.stock[soap.id]).toBe(3); // local stock is already right
    expect(snap.pendingSaleIds).toHaveLength(1);
  });

  it("does not double-count a sale when the server applied it but the response was lost", async () => {
    let dropNextResponse = false;
    const lossy: Transport = {
      async sync(req) {
        const res = await direct.sync(req);
        if (dropNextResponse) {
          dropNextResponse = false;
          throw new TransportError("connection dropped", "offline");
        }
        return res;
      },
    };
    const a = await device("aaaaaaaa", 1_700_000_000_000, lossy);
    const soap = await a.store.saveProduct({ ...base, name: "Soap", priceCents: 2500, initialStock: 10 });
    await a.store.recordSale([{ productId: soap.id, qty: 4 }]);

    dropNextResponse = true;
    expect((await a.engine.syncNow()).ok).toBe(false); // server has it, client does not know
    expect(await a.store.pendingCount()).toBe(3);

    const retry = await a.engine.syncNow(); // retry resends the same ops
    expect(retry).toMatchObject({ ok: true, rejected: 0 });
    expect(await a.store.pendingCount()).toBe(0);
    expect((await a.store.loadSnapshot()).rejections).toEqual([]);

    const server = await handleSync(db, { deviceId: "probe", cursor: 0, ops: [] });
    expect(server.changes.sales).toHaveLength(1);
    const total = server.changes.movements.reduce((sum, m) => sum + m.delta, 0);
    expect(total).toBe(6);
  });

  it("drops an operation the server permanently rejects instead of retrying forever, and tells the user", async () => {
    const a = await device("aaaaaaaa", 1_700_000_000_000);
    const soap = await a.store.saveProduct({ ...base, name: "Soap", priceCents: 2500, initialStock: 5 });
    await a.engine.syncNow();

    // Simulate the server being restored from a backup that predates the product.
    await db.raw.exec("TRUNCATE products, sales, sale_items, stock_movements, change_log RESTART IDENTITY CASCADE");
    await a.store.recordSale([{ productId: soap.id, qty: 1 }]);

    const result = await a.engine.syncNow();
    expect(result.ok).toBe(true);
    expect(result.rejected).toBe(1);
    expect(await a.store.pendingCount()).toBe(0); // queue is not blocked
    const snap = await a.store.loadSnapshot();
    expect(snap.rejections[0]).toMatchObject({ opType: "sale.create" });
  });

  it("validates input before queueing anything", async () => {
    const a = await device("aaaaaaaa", 1_700_000_000_000);
    await expect(a.store.saveProduct({ ...base, name: "  ", priceCents: 100 })).rejects.toBeInstanceOf(StoreError);
    await expect(a.store.recordSale([])).rejects.toBeInstanceOf(StoreError);
    await expect(a.store.adjustStock("missing", 3, "restock")).rejects.toBeInstanceOf(StoreError);
    expect(await a.store.pendingCount()).toBe(0);
  });
});

describe("two devices converge", () => {
  it("both sell the last item offline: no sale is lost and the oversell is visible", async () => {
    const a = await device("aaaaaaaa", 1_700_000_000_000);
    const b = await device("bbbbbbbb", 1_700_000_000_000);

    const soap = await a.store.saveProduct({ ...base, name: "Soap", priceCents: 2500, initialStock: 1 });
    await a.engine.syncNow();
    await b.engine.syncNow(); // B downloads the catalogue

    // Both go offline and sell the one remaining bar.
    await a.store.recordSale([{ productId: soap.id, qty: 1 }]);
    await b.store.recordSale([{ productId: soap.id, qty: 1 }]);
    expect((await a.store.loadSnapshot()).stock[soap.id]).toBe(0);
    expect((await b.store.loadSnapshot()).stock[soap.id]).toBe(0);

    await a.engine.syncNow();
    await b.engine.syncNow();
    await a.engine.syncNow();

    const [sa, sb] = [await a.store.loadSnapshot(), await b.store.loadSnapshot()];
    expect(sa.stock[soap.id]).toBe(-1);
    expect(sb.stock[soap.id]).toBe(-1);
    expect(sa.sales.map((s) => s.id).sort()).toEqual(sb.sales.map((s) => s.id).sort());
    expect(sa.sales).toHaveLength(2);
    expect(sa.pendingCount + sb.pendingCount).toBe(0);
  });

  it("an edit made on a phone whose clock is an hour slow still beats the version it was based on", async () => {
    const HOUR = 3_600_000;
    const a = await device("aaaaaaaa", 1_700_000_000_000);
    const b = await device("bbbbbbbb", 1_700_000_000_000 - HOUR); // B's wall clock is an hour behind

    const soap = await a.store.saveProduct({ ...base, name: "Soap", priceCents: 2500 });
    await a.engine.syncNow();
    await b.engine.syncNow(); // B downloads A's product and its version

    b.clock.t += 5000; // B edits "later", but by its own wrong wall clock this is an hour before A's create
    await b.store.saveProduct({ ...base, id: soap.id, name: "Soap (B edit)", priceCents: 2800 });
    await b.engine.syncNow();
    await a.engine.syncNow();

    // With raw timestamps B's edit would lose; the hybrid clock keeps causal order.
    expect((await a.store.getProduct(soap.id))?.name).toBe("Soap (B edit)");
    expect((await b.store.getProduct(soap.id))?.name).toBe("Soap (B edit)");
  });

  it("concurrent edits on two phones end up identical everywhere", async () => {
    const a = await device("aaaaaaaa", 1_700_000_000_000);
    const b = await device("bbbbbbbb", 1_700_000_000_000);
    const soap = await a.store.saveProduct({ ...base, name: "Soap", priceCents: 2500 });
    await a.engine.syncNow();
    await b.engine.syncNow();

    a.clock.t += 1000;
    await a.store.saveProduct({ ...base, id: soap.id, name: "Soap (A edit)", priceCents: 2500 });
    b.clock.t += 2000;
    await b.store.saveProduct({ ...base, id: soap.id, name: "Soap (B edit)", priceCents: 2800 });

    await a.engine.syncNow();
    await b.engine.syncNow();
    await a.engine.syncNow();

    const [pa, pb] = [await a.store.getProduct(soap.id), await b.store.getProduct(soap.id)];
    expect(pa).toEqual(pb);
    expect(pa?.name).toBe("Soap (B edit)"); // the later edit wins
    const server = await handleSync(db, { deviceId: "probe", cursor: 0, ops: [] });
    expect(server.changes.products[0]).toEqual(pa);
  });

  it("a later edit beats an earlier delete, and a later delete beats an earlier edit", async () => {
    const a = await device("aaaaaaaa", 1_700_000_000_000);
    const b = await device("bbbbbbbb", 1_700_000_000_000);
    const soap = await a.store.saveProduct({ ...base, name: "Soap", priceCents: 2500 });
    const tea = await a.store.saveProduct({ ...base, name: "Tea", priceCents: 9000 });
    await a.engine.syncNow();
    await b.engine.syncNow();

    // Soap: A deletes first, B edits afterwards -> edit wins.
    a.clock.t += 1000;
    await a.store.deleteProduct(soap.id);
    b.clock.t += 5000;
    await b.store.saveProduct({ ...base, id: soap.id, name: "Soap v2", priceCents: 2600 });
    // Tea: B edits first, A deletes afterwards -> delete wins.
    b.clock.t += 1000;
    await b.store.saveProduct({ ...base, id: tea.id, name: "Tea v2", priceCents: 9500 });
    a.clock.t += 9000;
    await a.store.deleteProduct(tea.id);

    for (const d of [a, b, a, b]) await d.engine.syncNow();

    for (const d of [a, b]) {
      const names = (await d.store.listProducts()).map((p) => p.name);
      expect(names).toEqual(["Soap v2"]);
    }
  });

  it("a brand-new device downloads the full history, including paged changes", async () => {
    const a = await device("aaaaaaaa", 1_700_000_000_000);
    for (let i = 0; i < 6; i++) {
      const p = await a.store.saveProduct({ ...base, name: `Item ${i}`, priceCents: 1000 + i, initialStock: 10 });
      await a.store.recordSale([{ productId: p.id, qty: 2 }]);
    }
    await a.engine.syncNow();

    const fresh = await device("cccccccc", 1_700_000_500_000, {
      // tiny pages force several round trips
      sync: (req) => handleSync(db, JSON.parse(JSON.stringify(req)), { pageSize: 5 }),
    });
    const result = await fresh.engine.syncNow();
    expect(result.ok).toBe(true);

    const [sa, sf] = [await a.store.loadSnapshot(), await fresh.store.loadSnapshot()];
    expect(sf.products).toEqual(sa.products);
    expect(sf.stock).toEqual(sa.stock);
    expect(sf.sales).toHaveLength(6);
  });
});

describe("sync engine", () => {
  it("runs one sync at a time and follows up if more work arrives meanwhile", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: Transport = {
      async sync(req): Promise<SyncResponse> {
        calls++;
        if (calls === 1) await gate;
        return direct.sync(req);
      },
    };
    const a = await device("aaaaaaaa", 1_700_000_000_000, slow);
    await a.store.saveProduct({ ...base, name: "Soap", priceCents: 2500 });

    const first = a.engine.syncNow();
    const second = a.engine.syncNow(); // requested while the first is in flight
    expect(second).toBe(first);
    release();
    await first;
    expect(calls).toBe(2); // a follow-up pass ran
    expect(await a.store.pendingCount()).toBe(0);
  });
});
