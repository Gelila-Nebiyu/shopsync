import type { Product, Sale, StockMovement } from "./models";

/**
 * Conflict-resolution rules. They are pure functions shared by the browser
 * (applying changes pulled from the server) and by the tests, and they mirror
 * what the SQL in `src/server/sync-service.ts` does.
 *
 *  1. Products are last-writer-wins, decided by the hybrid-logical-clock version.
 *     Deleting is just a write with `deleted: true`, so a delete and an edit
 *     resolve the same way as any two edits.
 *  2. Stock is NOT stored as a number that devices overwrite. It is an
 *     append-only ledger of movements (+restock, -sale, +/-adjustment), and the
 *     quantity on hand is the sum. Sums do not depend on order, so two devices
 *     that sell offline can never "lose" each other's sales.
 *  3. Sales and movements are immutable and identified by id, so applying the
 *     same one twice is a no-op (idempotent).
 */

export function pickProduct(current: Product | undefined, incoming: Product): Product {
  if (!current) return incoming;
  return incoming.version > current.version ? incoming : current;
}

export function stockByProduct(movements: Iterable<StockMovement>): Map<string, number> {
  const totals = new Map<string, number>();
  for (const m of movements) {
    totals.set(m.productId, (totals.get(m.productId) ?? 0) + m.delta);
  }
  return totals;
}

/** Deterministic id so client and server derive the *same* movement for a sale line. */
export function saleMovementId(saleId: string, productId: string): string {
  return `${saleId}:${productId}`;
}

/** The ledger entries a sale produces. Lines for the same product are summed into one movement. */
export function movementsForSale(sale: Sale): StockMovement[] {
  const qtyByProduct = new Map<string, number>();
  for (const item of sale.items) {
    qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) ?? 0) + item.qty);
  }
  return [...qtyByProduct].map(([productId, qty]) => ({
    id: saleMovementId(sale.id, productId),
    productId,
    delta: -qty,
    reason: "sale" as const,
    saleId: sale.id,
    deviceId: sale.deviceId,
    createdAt: sale.createdAt,
  }));
}

export function saleTotal(items: Sale["items"]): number {
  return items.reduce((sum, i) => sum + i.qty * i.unitPriceCents, 0);
}

/** Negative stock means two devices sold the same last items while offline. We surface it rather than hide it. */
export function isOversold(quantity: number): boolean {
  return quantity < 0;
}

export function isLowStock(quantity: number, lowStockAt: number): boolean {
  return quantity >= 0 && quantity <= lowStockAt;
}
