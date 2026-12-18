import type { SyncRequest, SyncResponse } from "../models";
import type { LocalStore } from "./local-store";

export class TransportError extends Error {
  constructor(
    message: string,
    /** "offline" = could not reach the server at all; "server" = it answered with an error. */
    readonly kind: "offline" | "server",
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface Transport {
  sync(request: SyncRequest): Promise<SyncResponse>;
}

export class HttpTransport implements Transport {
  constructor(
    private readonly url = "/api/sync",
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
  ) {}

  async sync(request: SyncRequest): Promise<SyncResponse> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
        cache: "no-store",
      });
    } catch {
      // fetch rejects when there is no network, DNS fails, or the connection drops.
      throw new TransportError("Cannot reach the server", "offline");
    }
    if (!response.ok) throw new TransportError(`Server responded with ${response.status}`, "server", response.status);
    return (await response.json()) as SyncResponse;
  }
}

/** Wraps a transport so the UI can simulate a dead connection (for demos and manual testing). */
export class SwitchableTransport implements Transport {
  private offline = false;
  constructor(private readonly inner: Transport) {}

  setOffline(value: boolean): void {
    this.offline = value;
  }

  async sync(request: SyncRequest): Promise<SyncResponse> {
    if (this.offline) throw new TransportError("Simulated offline mode is on", "offline");
    return this.inner.sync(request);
  }
}

export type SyncState = "idle" | "syncing" | "offline" | "error";

export interface SyncResult {
  ok: boolean;
  pushed: number;
  pulled: number;
  rejected: number;
  error?: string;
}

/** Wait before retry number `failures` (1, 2, 3, ...): 2s, 4s, 8s ... capped at one minute. */
export function backoffDelay(failures: number, baseMs = 2000, maxMs = 60_000): number {
  if (failures <= 0) return 0;
  return Math.min(maxMs, baseMs * 2 ** (failures - 1));
}

export class SyncEngine {
  state: SyncState = "idle";
  lastError: string | null = null;

  private inflight: Promise<SyncResult> | null = null;
  private runAgain = false;
  private listeners = new Set<() => void>();

  constructor(
    private readonly store: LocalStore,
    private readonly transport: Transport,
    private readonly batchSize = 100,
  ) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private setState(state: SyncState, error: string | null = null): void {
    this.state = state;
    this.lastError = error;
    for (const l of this.listeners) l();
  }

  /**
   * Push the outbox and pull remote changes. Only one sync runs at a time; if
   * another is requested while one is running (say the user just made a sale),
   * the running one is followed by a fresh pass so nothing is left behind.
   */
  syncNow(): Promise<SyncResult> {
    if (this.inflight) {
      this.runAgain = true;
      return this.inflight;
    }
    this.inflight = (async () => {
      let result: SyncResult;
      do {
        this.runAgain = false;
        result = await withCrossContextLock(() => this.runOnce());
      } while (this.runAgain && result.ok);
      return result;
    })().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async runOnce(): Promise<SyncResult> {
    this.setState("syncing");
    let pushed = 0;
    let pulled = 0;
    let rejected = 0;
    try {
      for (;;) {
        const entries = await this.store.peekOutbox(this.batchSize);
        const cursor = await this.store.getCursor();
        const response = await this.transport.sync({
          deviceId: this.store.deviceId,
          cursor,
          ops: entries.map((e) => e.op),
        });
        const outcome = await this.store.commitSync(entries, response);
        pushed += outcome.removed;
        pulled += outcome.pulled;
        rejected += response.rejected.length;

        const moreToPush = entries.length === this.batchSize && outcome.removed > 0;
        if (!response.hasMore && !moreToPush) break;
      }
      this.setState("idle");
      return { ok: true, pushed, pulled, rejected };
    } catch (err) {
      const offline = err instanceof TransportError && err.kind === "offline";
      const message = err instanceof Error ? err.message : "Sync failed";
      this.setState(offline ? "offline" : "error", message);
      return { ok: false, pushed, pulled, rejected, error: message };
    }
  }
}

/**
 * The page and the service worker can both try to sync at once. The Web Locks API
 * makes them take turns. (Sync is idempotent so correctness never depends on this;
 * it just avoids sending the same batch twice.)
 */
async function withCrossContextLock<T>(fn: () => Promise<T>): Promise<T> {
  // Structural type: `Navigator` (window) and `WorkerNavigator` (service worker) both have `locks`.
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
  if (!locks) return fn();
  return locks.request("shopsync-sync", fn) as Promise<T>;
}
