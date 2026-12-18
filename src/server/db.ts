import { Pool } from "pg";
import { SCHEMA_STATEMENTS } from "./schema";

/**
 * A deliberately tiny database interface. Production uses `pg`; the tests run the
 * exact same SQL against PGlite (real PostgreSQL compiled to WebAssembly), so the
 * sync logic is tested against genuine Postgres behaviour without needing Docker.
 */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function createPgDb(connectionString: string): Db {
  const pool = new Pool({ connectionString, max: 10 });
  pool.on("error", (err) => console.error("[db] idle client error", err));

  return {
    async query<T>(sql: string, params?: unknown[]) {
      const res = await pool.query(sql, params);
      return res.rows as T[];
    },
    async transaction<T>(fn: (tx: Queryable) => Promise<T>) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn({
          async query<R>(sql: string, params?: unknown[]) {
            const res = await client.query(sql, params);
            return res.rows as R[];
          },
        });
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

/** Create tables if missing. The advisory lock makes this safe when several app instances start together. */
export async function ensureSchema(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [727274]);
    for (const statement of SCHEMA_STATEMENTS) await tx.query(statement);
  });
}

const globalForDb = globalThis as unknown as { __shopsyncDb?: Promise<Db> };

/** Lazily connect once per server process (and across hot reloads in dev). */
export function getDb(): Promise<Db> {
  if (!globalForDb.__shopsyncDb) {
    const url = process.env.DATABASE_URL;
    if (!url) {
      return Promise.reject(new Error("DATABASE_URL is not set. Copy .env.example to .env or use `docker compose up`."));
    }
    const pending = (async () => {
      const db = createPgDb(url);
      await ensureSchema(db);
      return db;
    })();
    // If start-up fails (e.g. database not ready yet), allow the next request to retry.
    pending.catch(() => {
      globalForDb.__shopsyncDb = undefined;
    });
    globalForDb.__shopsyncDb = pending;
  }
  return globalForDb.__shopsyncDb;
}
