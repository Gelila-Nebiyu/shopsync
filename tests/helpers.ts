import { PGlite } from "@electric-sql/pglite";
import { ensureSchema, type Db, type Queryable } from "@/server/db";
import type { Op, Product, StockMovement, Sale } from "@/lib/models";
import { formatVersion } from "@/lib/clock";

/** Real PostgreSQL (WASM) behind the same `Db` interface the app uses with `pg`. */
export async function createTestDb(): Promise<Db & { raw: PGlite }> {
  const pg = new PGlite();
  const wrap = (q: { query: PGlite["query"] }): Queryable => ({
    async query<T>(sql: string, params?: unknown[]) {
      const res = await q.query(sql, params);
      return res.rows as T[];
    },
  });
  const db: Db & { raw: PGlite } = {
    raw: pg,
    ...wrap(pg),
    transaction: (fn) => pg.transaction((tx) => fn(wrap(tx as unknown as { query: PGlite["query"] }))),
    close: () => pg.close(),
  };
  await ensureSchema(db);
  return db;
}

let counter = 0;
export const uid = (prefix: string) => `${prefix}${++counter}`;

/** Build a version string for a given logical time and device, e.g. v(5, "a"). */
export const v = (wall: number, device = "aaaaaaaa", count = 0) => formatVersion(wall, count, device);

export function product(overrides: Partial<Product> = {}): Product {
  return {
    id: uid("p"),
    name: "Sugar 1kg",
    sku: "SUG-1",
    priceCents: 12000,
    unit: "pcs",
    lowStockAt: 5,
    deleted: false,
    version: v(1000),
    ...overrides,
  };
}

export const upsertOp = (p: Product): Op => ({ id: uid("op"), type: "product.upsert", product: p });

export function adjustOp(productId: string, delta: number, reason: "restock" | "adjust" = "restock"): Op {
  const movement: StockMovement = {
    id: uid("m"),
    productId,
    delta,
    reason,
    saleId: null,
    deviceId: "dev-a",
    createdAt: new Date(1_700_000_000_000).toISOString(),
  };
  return { id: uid("op"), type: "stock.adjust", movement };
}

export function saleOp(p: Product, qty: number, overrides: Partial<Sale> = {}): Op {
  const sale: Sale = {
    id: uid("s"),
    totalCents: p.priceCents * qty,
    deviceId: "dev-a",
    createdAt: new Date(1_700_000_100_000).toISOString(),
    items: [{ productId: p.id, name: p.name, qty, unitPriceCents: p.priceCents }],
    ...overrides,
  };
  return { id: uid("op"), type: "sale.create", sale };
}
