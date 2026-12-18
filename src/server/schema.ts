/**
 * PostgreSQL schema, applied idempotently at start-up (see `ensureSchema` in db.ts).
 * Each entry is one statement so the same list runs on `pg` and on PGlite in tests.
 *
 * Design notes:
 *  - `products` holds the current winner of last-writer-wins, keyed by HLC `version`.
 *  - `stock_movements`, `sales` and `sale_items` are append-only; stock on hand is SUM(delta).
 *  - `change_log` is the replication feed. Every row that changed gets an entry with a
 *    monotonically increasing `seq`; a device remembers the last `seq` it has seen (its cursor)
 *    and asks only for what came after.
 */
export const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS products (
     id            text PRIMARY KEY,
     name          text NOT NULL,
     sku           text NOT NULL DEFAULT '',
     price_cents   integer NOT NULL CHECK (price_cents >= 0),
     unit          text NOT NULL,
     low_stock_at  integer NOT NULL DEFAULT 0 CHECK (low_stock_at >= 0),
     deleted       boolean NOT NULL DEFAULT false,
     version       text NOT NULL,
     updated_at    timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS sales (
     id           text PRIMARY KEY,
     total_cents  integer NOT NULL CHECK (total_cents >= 0),
     device_id    text NOT NULL,
     created_at   timestamptz NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS sale_items (
     sale_id           text NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
     position          integer NOT NULL,
     product_id        text NOT NULL REFERENCES products(id),
     name              text NOT NULL,
     qty               integer NOT NULL CHECK (qty > 0),
     unit_price_cents  integer NOT NULL CHECK (unit_price_cents >= 0),
     PRIMARY KEY (sale_id, position)
   )`,
  `CREATE TABLE IF NOT EXISTS stock_movements (
     id          text PRIMARY KEY,
     product_id  text NOT NULL REFERENCES products(id),
     delta       integer NOT NULL CHECK (delta <> 0),
     reason      text NOT NULL CHECK (reason IN ('sale', 'restock', 'adjust')),
     sale_id     text REFERENCES sales(id) ON DELETE CASCADE,
     device_id   text NOT NULL,
     created_at  timestamptz NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS stock_movements_product_idx ON stock_movements (product_id)`,
  `CREATE TABLE IF NOT EXISTS change_log (
     seq     bigserial PRIMARY KEY,
     kind    text NOT NULL CHECK (kind IN ('product', 'movement', 'sale')),
     ref_id  text NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS devices (
     id            text PRIMARY KEY,
     first_seen    timestamptz NOT NULL DEFAULT now(),
     last_sync_at  timestamptz NOT NULL DEFAULT now()
   )`,
];
