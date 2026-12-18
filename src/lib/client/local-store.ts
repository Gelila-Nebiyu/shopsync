import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { HybridClock } from "../clock";
import { newDeviceId, newId } from "../ids";
import { movementsForSale, pickProduct, saleTotal, stockByProduct } from "../merge";
import type { Op, Product, Reason, Sale, StockMovement, SyncResponse } from "../models";

/**
 * The browser-side database (IndexedDB). Every write the user makes lands here
 * first, in a single transaction together with an entry in the *outbox*, so the
 * app works identically online and offline and nothing is lost if the tab is
 * closed or the phone restarts before the network returns.
 */

interface OutboxRecord {
  op: Op;
  queuedAt: string;
}

interface ShopDB extends DBSchema {
  products: { key: string; value: Product };
  movements: { key: string; value: StockMovement; indexes: { byProduct: string } };
  sales: { key: string; value: Sale; indexes: { byCreatedAt: string } };
  /** Operations waiting to be pushed, in the order they happened (auto-increment key). */
  outbox: { key: number; value: OutboxRecord };
  meta: { key: string; value: unknown };
}

export class StoreError extends Error {}

export interface ProductInput {
  id?: string;
  name: string;
  sku: string;
  priceCents: number;
  unit: string;
  lowStockAt: number;
  /** Only used when creating a product. */
  initialStock?: number;
}

export interface SaleLine {
  productId: string;
  qty: number;
}

export interface OutboxEntry {
  key: number;
  op: Op;
}

export interface RejectionRecord {
  id: string;
  reason: string;
  opType: Op["type"] | "unknown";
  at: string;
}

export interface Snapshot {
  products: Product[];
  stock: Record<string, number>;
  sales: Sale[];
  pendingCount: number;
  pendingByType: Record<string, number>;
  pendingSaleIds: string[];
  lastSyncAt: string | null;
  cursor: number;
  rejections: RejectionRecord[];
}

export interface StoreOptions {
  name?: string;
  /** Only used the first time a database is created. */
  deviceId?: string;
  now?: () => number;
}

export class LocalStore {
  private listeners = new Set<() => void>();
  private channel: BroadcastChannel | null = null;

  private constructor(
    private readonly db: IDBPDatabase<ShopDB>,
    readonly deviceId: string,
    private readonly clock: HybridClock,
    private readonly now: () => number,
    channelName: string,
  ) {
    if (typeof BroadcastChannel !== "undefined") {
      this.channel = new BroadcastChannel(channelName);
      // Another tab (or the service worker) changed the data: refresh our views.
      this.channel.onmessage = () => this.emit();
    }
  }

  static async open(options: StoreOptions = {}): Promise<LocalStore> {
    const name = options.name ?? "shopsync";
    const now = options.now ?? Date.now;
    const db = await openDB<ShopDB>(name, 1, {
      upgrade(upgradeDb) {
        upgradeDb.createObjectStore("products", { keyPath: "id" });
        upgradeDb.createObjectStore("movements", { keyPath: "id" }).createIndex("byProduct", "productId");
        upgradeDb.createObjectStore("sales", { keyPath: "id" }).createIndex("byCreatedAt", "createdAt");
        upgradeDb.createObjectStore("outbox", { autoIncrement: true });
        upgradeDb.createObjectStore("meta");
      },
    });

    let deviceId = (await db.get("meta", "deviceId")) as string | undefined;
    if (!deviceId) {
      deviceId = options.deviceId ?? newDeviceId();
      await db.put("meta", deviceId, "deviceId");
    }
    const storedClock = (await db.get("meta", "clock")) as string | undefined;
    const clock = new HybridClock(deviceId, now, storedClock);
    return new LocalStore(db, deviceId, clock, now, `shopsync:${name}`);
  }

  close(): void {
    this.channel?.close();
    this.db.close();
  }

  // ---------------------------------------------------------------- change notifications

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  /** Tell this tab's views and every other tab/worker using the same database. */
  private notify(): void {
    this.emit();
    this.channel?.postMessage("changed");
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }

  // ---------------------------------------------------------------- local writes

  async saveProduct(input: ProductInput): Promise<Product> {
    const name = input.name.trim();
    const unit = input.unit.trim();
    if (!name) throw new StoreError("Product name is required.");
    if (!unit) throw new StoreError("Unit is required.");
    if (!Number.isInteger(input.priceCents) || input.priceCents < 0) throw new StoreError("Price must be zero or more.");
    if (!Number.isInteger(input.lowStockAt) || input.lowStockAt < 0) throw new StoreError("Low-stock level must be zero or more.");
    const initial = input.initialStock ?? 0;
    if (!Number.isInteger(initial) || initial < 0) throw new StoreError("Opening stock must be zero or more.");

    const tx = this.db.transaction(["products", "movements", "outbox", "meta"], "readwrite");
    const existing = input.id ? await tx.objectStore("products").get(input.id) : undefined;
    if (input.id && !existing) throw new StoreError("That product no longer exists.");

    const product: Product = {
      id: input.id ?? newId(),
      name,
      sku: input.sku.trim(),
      priceCents: input.priceCents,
      unit,
      lowStockAt: input.lowStockAt,
      deleted: false,
      version: this.clock.tick(),
    };
    await tx.objectStore("products").put(product);
    await tx.objectStore("outbox").add({ op: { id: newId(), type: "product.upsert", product }, queuedAt: this.iso() });

    if (!existing && initial > 0) {
      const movement = this.makeMovement(product.id, initial, "restock");
      await tx.objectStore("movements").put(movement);
      await tx.objectStore("outbox").add({ op: { id: newId(), type: "stock.adjust", movement }, queuedAt: this.iso() });
    }
    await tx.objectStore("meta").put(this.clock.current(), "clock");
    await tx.done;
    this.notify();
    return product;
  }

  async deleteProduct(id: string): Promise<void> {
    const tx = this.db.transaction(["products", "outbox", "meta"], "readwrite");
    const existing = await tx.objectStore("products").get(id);
    if (!existing) throw new StoreError("That product no longer exists.");
    const product: Product = { ...existing, deleted: true, version: this.clock.tick() };
    await tx.objectStore("products").put(product);
    await tx.objectStore("outbox").add({ op: { id: newId(), type: "product.upsert", product }, queuedAt: this.iso() });
    await tx.objectStore("meta").put(this.clock.current(), "clock");
    await tx.done;
    this.notify();
  }

  async adjustStock(productId: string, delta: number, reason: Exclude<Reason, "sale">): Promise<StockMovement> {
    if (!Number.isInteger(delta) || delta === 0) throw new StoreError("Enter a whole number other than zero.");
    const tx = this.db.transaction(["products", "movements", "outbox"], "readwrite");
    const product = await tx.objectStore("products").get(productId);
    if (!product || product.deleted) throw new StoreError("That product no longer exists.");
    const movement = this.makeMovement(productId, delta, reason);
    await tx.objectStore("movements").put(movement);
    await tx.objectStore("outbox").add({ op: { id: newId(), type: "stock.adjust", movement }, queuedAt: this.iso() });
    await tx.done;
    this.notify();
    return movement;
  }

  /** Record a sale. Names and prices are copied onto the sale so later price edits never rewrite history. */
  async recordSale(lines: SaleLine[]): Promise<Sale> {
    if (lines.length === 0) throw new StoreError("The cart is empty.");
    const merged = new Map<string, number>();
    for (const line of lines) {
      if (!Number.isInteger(line.qty) || line.qty < 1) throw new StoreError("Quantities must be whole numbers of at least 1.");
      merged.set(line.productId, (merged.get(line.productId) ?? 0) + line.qty);
    }

    const tx = this.db.transaction(["products", "sales", "movements", "outbox"], "readwrite");
    const items: Sale["items"] = [];
    for (const [productId, qty] of merged) {
      const product = await tx.objectStore("products").get(productId);
      if (!product || product.deleted) throw new StoreError("A product in the cart is no longer available.");
      items.push({ productId, name: product.name, qty, unitPriceCents: product.priceCents });
    }
    const sale: Sale = {
      id: newId(),
      totalCents: saleTotal(items),
      deviceId: this.deviceId,
      createdAt: this.iso(),
      items,
    };
    await tx.objectStore("sales").put(sale);
    for (const movement of movementsForSale(sale)) await tx.objectStore("movements").put(movement);
    await tx.objectStore("outbox").add({ op: { id: newId(), type: "sale.create", sale }, queuedAt: this.iso() });
    await tx.done;
    this.notify();
    return sale;
  }

  private makeMovement(productId: string, delta: number, reason: Reason): StockMovement {
    return { id: newId(), productId, delta, reason, saleId: null, deviceId: this.deviceId, createdAt: this.iso() };
  }

  // ---------------------------------------------------------------- reads

  async listProducts(): Promise<Product[]> {
    const all = await this.db.getAll("products");
    return all.filter((p) => !p.deleted).sort((a, b) => a.name.localeCompare(b.name));
  }

  async getProduct(id: string): Promise<Product | undefined> {
    return this.db.get("products", id);
  }

  /** Newest first. */
  async listSales(limit = 200): Promise<Sale[]> {
    const out: Sale[] = [];
    let cursor = await this.db.transaction("sales").store.index("byCreatedAt").openCursor(null, "prev");
    while (cursor && out.length < limit) {
      out.push(cursor.value);
      cursor = await cursor.continue();
    }
    return out;
  }

  async stockLevels(): Promise<Map<string, number>> {
    return stockByProduct(await this.db.getAll("movements"));
  }

  async peekOutbox(limit: number): Promise<OutboxEntry[]> {
    const out: OutboxEntry[] = [];
    let cursor = await this.db.transaction("outbox").store.openCursor();
    while (cursor && out.length < limit) {
      out.push({ key: cursor.key, op: cursor.value.op });
      cursor = await cursor.continue();
    }
    return out;
  }

  async pendingCount(): Promise<number> {
    return this.db.count("outbox");
  }

  async getCursor(): Promise<number> {
    return ((await this.db.get("meta", "cursor")) as number | undefined) ?? 0;
  }

  async loadSnapshot(): Promise<Snapshot> {
    const [products, levels, sales, outbox, lastSyncAt, cursor, rejections] = await Promise.all([
      this.listProducts(),
      this.stockLevels(),
      this.listSales(),
      this.db.getAll("outbox"),
      this.db.get("meta", "lastSyncAt") as Promise<string | undefined>,
      this.getCursor(),
      this.db.get("meta", "rejections") as Promise<RejectionRecord[] | undefined>,
    ]);
    const pendingByType: Record<string, number> = {};
    for (const r of outbox) pendingByType[r.op.type] = (pendingByType[r.op.type] ?? 0) + 1;
    return {
      products,
      stock: Object.fromEntries(levels),
      sales,
      pendingCount: outbox.length,
      pendingByType,
      pendingSaleIds: outbox.flatMap((r) => (r.op.type === "sale.create" ? [r.op.sale.id] : [])),
      lastSyncAt: lastSyncAt ?? null,
      cursor,
      rejections: rejections ?? [],
    };
  }

  // ---------------------------------------------------------------- sync

  /**
   * Called after a server round trip. In ONE transaction: drop the acknowledged
   * operations from the outbox, merge the server's changes, and advance the cursor.
   * If anything fails, nothing is applied and the whole batch is simply retried.
   */
  async commitSync(entries: OutboxEntry[], response: SyncResponse): Promise<{ removed: number; pulled: number }> {
    const done = new Set([...response.acked, ...response.rejected.map((r) => r.id)]);
    const tx = this.db.transaction(["outbox", "products", "movements", "sales", "meta"], "readwrite");

    let removed = 0;
    for (const entry of entries) {
      if (done.has(entry.op.id)) {
        await tx.objectStore("outbox").delete(entry.key);
        removed += 1;
      }
    }

    for (const incoming of response.changes.products) {
      const current = await tx.objectStore("products").get(incoming.id);
      const winner = pickProduct(current, incoming);
      if (winner !== current) await tx.objectStore("products").put(winner);
      this.clock.observe(incoming.version); // keep our next local edit newer than anything we have seen
    }
    for (const movement of response.changes.movements) await tx.objectStore("movements").put(movement);
    for (const sale of response.changes.sales) await tx.objectStore("sales").put(sale);

    if (response.rejected.length > 0) {
      const byId = new Map(entries.map((e) => [e.op.id, e.op.type] as const));
      const at = this.iso();
      const fresh: RejectionRecord[] = response.rejected.map((r) => ({
        id: r.id,
        reason: r.reason,
        opType: byId.get(r.id) ?? "unknown",
        at,
      }));
      const previous = ((await tx.objectStore("meta").get("rejections")) as RejectionRecord[] | undefined) ?? [];
      await tx.objectStore("meta").put([...fresh, ...previous].slice(0, 20), "rejections");
    }

    await tx.objectStore("meta").put(response.cursor, "cursor");
    await tx.objectStore("meta").put(this.iso(), "lastSyncAt");
    await tx.objectStore("meta").put(this.clock.current(), "clock");
    await tx.done;

    const pulled = response.changes.products.length + response.changes.movements.length + response.changes.sales.length;
    if (removed > 0 || pulled > 0) this.notify();
    return { removed, pulled };
  }

  async clearRejections(): Promise<void> {
    await this.db.put("meta", [], "rejections");
    this.notify();
  }

  /** Wipe local data (including unsynced work) and re-download from the server on the next sync. */
  async resetLocalData(): Promise<void> {
    const tx = this.db.transaction(["products", "movements", "sales", "outbox", "meta"], "readwrite");
    await Promise.all([
      tx.objectStore("products").clear(),
      tx.objectStore("movements").clear(),
      tx.objectStore("sales").clear(),
      tx.objectStore("outbox").clear(),
      tx.objectStore("meta").delete("cursor"),
      tx.objectStore("meta").delete("lastSyncAt"),
      tx.objectStore("meta").delete("rejections"),
    ]);
    await tx.done;
    this.notify();
  }
}
