import { z } from "zod";

/**
 * Shared data model. These zod schemas are the single source of truth for the
 * wire format: the server validates every incoming operation with them and the
 * client imports only the inferred types.
 *
 * Money is stored as integer "cents" (santim for ETB) to avoid float errors.
 */

export const REASONS = ["sale", "restock", "adjust"] as const;

export const productSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  sku: z.string().trim().max(64),
  priceCents: z.number().int().min(0).max(100_000_000),
  unit: z.string().trim().min(1).max(24),
  lowStockAt: z.number().int().min(0).max(1_000_000),
  deleted: z.boolean(),
  /** Hybrid-logical-clock string. Higher string wins (last-writer-wins). */
  version: z.string().min(1).max(64),
});

export const stockMovementSchema = z.object({
  id: z.string().min(1).max(100),
  productId: z.string().min(1).max(64),
  /** Positive = stock in, negative = stock out. Never zero. */
  delta: z
    .number()
    .int()
    .min(-1_000_000)
    .max(1_000_000)
    .refine((n) => n !== 0, "delta must not be zero"),
  reason: z.enum(REASONS),
  saleId: z.string().min(1).max(64).nullable(),
  deviceId: z.string().min(1).max(64),
  createdAt: z.iso.datetime(),
});

export const saleItemSchema = z.object({
  productId: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  qty: z.number().int().min(1).max(1_000_000),
  unitPriceCents: z.number().int().min(0).max(100_000_000),
});

export const saleSchema = z.object({
  id: z.string().min(1).max(64),
  totalCents: z.number().int().min(0),
  deviceId: z.string().min(1).max(64),
  createdAt: z.iso.datetime(),
  items: z.array(saleItemSchema).min(1).max(200),
});

export const opSchema = z.discriminatedUnion("type", [
  z.object({ id: z.string().min(1).max(64), type: z.literal("product.upsert"), product: productSchema }),
  z.object({ id: z.string().min(1).max(64), type: z.literal("sale.create"), sale: saleSchema }),
  z.object({ id: z.string().min(1).max(64), type: z.literal("stock.adjust"), movement: stockMovementSchema }),
]);

export const MAX_OPS_PER_REQUEST = 200;

/** The envelope is validated strictly; individual ops are validated one by one so one bad op cannot block the rest. */
export const syncRequestSchema = z.object({
  deviceId: z.string().min(1).max(64),
  cursor: z.number().int().min(0),
  ops: z.array(z.unknown()).max(MAX_OPS_PER_REQUEST),
});

export type Product = z.infer<typeof productSchema>;
export type StockMovement = z.infer<typeof stockMovementSchema>;
export type SaleItem = z.infer<typeof saleItemSchema>;
export type Sale = z.infer<typeof saleSchema>;
export type Op = z.infer<typeof opSchema>;
export type Reason = (typeof REASONS)[number];

export interface Rejection {
  id: string;
  reason: string;
}

export interface Changes {
  products: Product[];
  movements: StockMovement[];
  sales: Sale[];
}

export interface SyncRequest {
  deviceId: string;
  cursor: number;
  ops: Op[];
}

export interface SyncResponse {
  /** Ops that were applied (or had already been applied earlier). Safe to drop from the outbox. */
  acked: string[];
  /** Ops the server refused permanently. Dropped from the outbox and shown to the user. */
  rejected: Rejection[];
  /** New cursor: the highest change-log sequence included in `changes`. */
  cursor: number;
  changes: Changes;
  /** True when more changes are waiting; the client should sync again immediately. */
  hasMore: boolean;
}
