import {
  opSchema,
  syncRequestSchema,
  type Changes,
  type Op,
  type Product,
  type Rejection,
  type Sale,
  type StockMovement,
  type SyncResponse,
} from "@/lib/models";
import { movementsForSale, saleTotal } from "@/lib/merge";
import type { Db, Queryable } from "./db";

export const DEFAULT_PAGE_SIZE = 500;
/** Arbitrary constant; serialises writers so change_log sequence order equals commit order. */
const WRITER_LOCK_KEY = 727275;

export class SyncValidationError extends Error {}

/** Raised for operations the server refuses permanently (as opposed to transient failures worth retrying). */
class OpRejected extends Error {}

type Row = Record<string, unknown>;

/**
 * One round trip does both directions:
 *   1. apply the device's queued operations (idempotently, each in its own savepoint), then
 *   2. return everything that changed on the server after the device's cursor.
 */
export async function handleSync(
  db: Db,
  body: unknown,
  options: { pageSize?: number } = {},
): Promise<SyncResponse> {
  const parsed = syncRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new SyncValidationError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  }
  const { deviceId, ops: rawOps } = parsed.data;
  const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;

  return db.transaction(async (tx) => {
    const acked: string[] = [];
    const rejected: Rejection[] = [];

    if (rawOps.length > 0) {
      // Writers take turns. Without this, a transaction that obtained a lower `seq` could commit
      // after one with a higher `seq`, and a reader could advance its cursor past a change it never saw.
      await tx.query("SELECT pg_advisory_xact_lock($1)", [WRITER_LOCK_KEY]);
    }
    await tx.query(
      `INSERT INTO devices (id) VALUES ($1)
       ON CONFLICT (id) DO UPDATE SET last_sync_at = now()`,
      [deviceId],
    );

    for (const raw of rawOps) {
      const op = opSchema.safeParse(raw);
      if (!op.success) {
        const id = typeof (raw as Row | null)?.id === "string" ? String((raw as Row).id) : "unknown";
        rejected.push({ id, reason: `invalid operation: ${op.error.issues[0]?.message ?? "bad shape"}` });
        continue;
      }
      await tx.query("SAVEPOINT apply_op");
      try {
        await applyOp(tx, op.data);
        await tx.query("RELEASE SAVEPOINT apply_op");
        acked.push(op.data.id);
      } catch (err) {
        await tx.query("ROLLBACK TO SAVEPOINT apply_op");
        await tx.query("RELEASE SAVEPOINT apply_op");
        const reason = toRejection(err);
        if (reason === null) throw err; // transient/unknown failure: abort so the client retries the whole batch
        rejected.push({ id: op.data.id, reason });
      }
    }

    const { cursor, changes, hasMore } = await pull(tx, parsed.data.cursor, pageSize);
    return { acked, rejected, cursor, changes, hasMore };
  });
}

/** Constraint violations (SQLSTATE class 23) and our own rejections are permanent; anything else is transient. */
function toRejection(err: unknown): string | null {
  if (err instanceof OpRejected) return err.message;
  const code = (err as { code?: string } | null)?.code;
  if (typeof code === "string" && code.startsWith("23")) {
    return code === "23503" ? "refers to a product or sale the server does not have" : `constraint violation (${code})`;
  }
  return null;
}

async function logChange(tx: Queryable, kind: "product" | "movement" | "sale", refId: string): Promise<void> {
  await tx.query("INSERT INTO change_log (kind, ref_id) VALUES ($1, $2)", [kind, refId]);
}

async function applyOp(tx: Queryable, op: Op): Promise<void> {
  switch (op.type) {
    case "product.upsert": {
      const p = op.product;
      // Last-writer-wins by HLC version. COLLATE "C" forces byte-wise comparison so SQL orders
      // versions exactly as JavaScript's `>` does, whatever the database locale is.
      const rows = await tx.query(
        `INSERT INTO products (id, name, sku, price_cents, unit, low_stock_at, deleted, version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name, sku = EXCLUDED.sku, price_cents = EXCLUDED.price_cents,
           unit = EXCLUDED.unit, low_stock_at = EXCLUDED.low_stock_at, deleted = EXCLUDED.deleted,
           version = EXCLUDED.version, updated_at = now()
         WHERE products.version COLLATE "C" < EXCLUDED.version COLLATE "C"
         RETURNING id`,
        [p.id, p.name, p.sku, p.priceCents, p.unit, p.lowStockAt, p.deleted, p.version],
      );
      if (rows.length > 0) await logChange(tx, "product", p.id);
      return;
    }

    case "stock.adjust": {
      const m = op.movement;
      if (m.reason === "sale" || m.saleId !== null) {
        throw new OpRejected("sale movements are derived from sales and cannot be pushed directly");
      }
      const rows = await tx.query(
        `INSERT INTO stock_movements (id, product_id, delta, reason, sale_id, device_id, created_at)
         VALUES ($1, $2, $3, $4, NULL, $5, $6)
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [m.id, m.productId, m.delta, m.reason, m.deviceId, m.createdAt],
      );
      if (rows.length > 0) await logChange(tx, "movement", m.id);
      return;
    }

    case "sale.create": {
      const s = op.sale;
      if (saleTotal(s.items) !== s.totalCents) {
        throw new OpRejected("sale total does not match its line items");
      }
      const inserted = await tx.query(
        `INSERT INTO sales (id, total_cents, device_id, created_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [s.id, s.totalCents, s.deviceId, s.createdAt],
      );
      if (inserted.length === 0) return; // already applied: retries are harmless

      for (const [position, item] of s.items.entries()) {
        await tx.query(
          `INSERT INTO sale_items (sale_id, position, product_id, name, qty, unit_price_cents)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [s.id, position, item.productId, item.name, item.qty, item.unitPriceCents],
        );
      }
      // The ledger entries are derived with the same function the browser uses, so ids match.
      for (const m of movementsForSale(s)) {
        await tx.query(
          `INSERT INTO stock_movements (id, product_id, delta, reason, sale_id, device_id, created_at)
           VALUES ($1, $2, $3, 'sale', $4, $5, $6)
           ON CONFLICT (id) DO NOTHING`,
          [m.id, m.productId, m.delta, s.id, m.deviceId, m.createdAt],
        );
        await logChange(tx, "movement", m.id);
      }
      await logChange(tx, "sale", s.id);
      return;
    }
  }
}

async function pull(tx: Queryable, requestedCursor: number, pageSize: number) {
  // If the server was restored from an older backup, a device's cursor can be ahead of reality.
  // Start over from 0: merging is idempotent, so a full re-download is always safe.
  const [max] = await tx.query<{ max: string | number | bigint }>("SELECT COALESCE(MAX(seq), 0) AS max FROM change_log");
  let cursor = requestedCursor;
  if (cursor > Number(max?.max ?? 0)) cursor = 0;

  const log = await tx.query<{ seq: string | number | bigint; kind: string; ref_id: string }>(
    "SELECT seq, kind, ref_id FROM change_log WHERE seq > $1 ORDER BY seq LIMIT $2",
    [cursor, pageSize + 1],
  );
  const hasMore = log.length > pageSize;
  const page = hasMore ? log.slice(0, pageSize) : log;
  const last = page[page.length - 1];
  const newCursor = last ? Number(last.seq) : cursor;

  const ids = (kind: string) => [...new Set(page.filter((e) => e.kind === kind).map((e) => e.ref_id))];
  const changes: Changes = {
    products: await loadProducts(tx, ids("product")),
    movements: await loadMovements(tx, ids("movement")),
    sales: await loadSales(tx, ids("sale")),
  };
  return { cursor: newCursor, changes, hasMore };
}

const iso = (value: unknown): string => new Date(value as string | number | Date).toISOString();

async function loadProducts(tx: Queryable, ids: string[]): Promise<Product[]> {
  if (ids.length === 0) return [];
  const rows = await tx.query<Row>(
    `SELECT id, name, sku, price_cents, unit, low_stock_at, deleted, version
       FROM products WHERE id = ANY($1::text[])`,
    [ids],
  );
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    sku: String(r.sku),
    priceCents: Number(r.price_cents),
    unit: String(r.unit),
    lowStockAt: Number(r.low_stock_at),
    deleted: Boolean(r.deleted),
    version: String(r.version),
  }));
}

async function loadMovements(tx: Queryable, ids: string[]): Promise<StockMovement[]> {
  if (ids.length === 0) return [];
  const rows = await tx.query<Row>(
    `SELECT id, product_id, delta, reason, sale_id, device_id, created_at
       FROM stock_movements WHERE id = ANY($1::text[])`,
    [ids],
  );
  return rows.map((r) => ({
    id: String(r.id),
    productId: String(r.product_id),
    delta: Number(r.delta),
    reason: r.reason as StockMovement["reason"],
    saleId: r.sale_id === null ? null : String(r.sale_id),
    deviceId: String(r.device_id),
    createdAt: iso(r.created_at),
  }));
}

async function loadSales(tx: Queryable, ids: string[]): Promise<Sale[]> {
  if (ids.length === 0) return [];
  const sales = await tx.query<Row>(
    `SELECT id, total_cents, device_id, created_at FROM sales WHERE id = ANY($1::text[])`,
    [ids],
  );
  const items = await tx.query<Row>(
    `SELECT sale_id, product_id, name, qty, unit_price_cents
       FROM sale_items WHERE sale_id = ANY($1::text[]) ORDER BY sale_id, position`,
    [ids],
  );
  const bySale = new Map<string, Sale["items"]>();
  for (const r of items) {
    const list = bySale.get(String(r.sale_id)) ?? [];
    list.push({
      productId: String(r.product_id),
      name: String(r.name),
      qty: Number(r.qty),
      unitPriceCents: Number(r.unit_price_cents),
    });
    bySale.set(String(r.sale_id), list);
  }
  return sales.map((r) => ({
    id: String(r.id),
    totalCents: Number(r.total_cents),
    deviceId: String(r.device_id),
    createdAt: iso(r.created_at),
    items: bySale.get(String(r.id)) ?? [],
  }));
}
