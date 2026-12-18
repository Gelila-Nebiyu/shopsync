import { SYNC_TAG } from "./constants";
import { backoffDelay, type SyncEngine } from "./sync-engine";
import type { LocalStore } from "./local-store";

const PERIODIC_MS = 30_000;
const DEBOUNCE_MS = 600;

/**
 * Decides WHEN to sync (the engine decides how). Triggers:
 *  - right after the app starts and whenever the tab becomes visible,
 *  - when the browser reports the network is back,
 *  - shortly after any local change,
 *  - every 30 seconds to pick up other devices' changes,
 *  - retries with exponential backoff after a failure.
 * Browser-only: it listens to window/document events.
 */
export class AutoSync {
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  private cleanup: Array<() => void> = [];
  private stopped = true;

  constructor(
    private readonly engine: SyncEngine,
    private readonly store: LocalStore,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;

    const onOnline = () => this.trigger(0);
    const onVisible = () => {
      if (document.visibilityState === "visible") this.trigger(0);
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    this.cleanup.push(
      () => window.removeEventListener("online", onOnline),
      () => document.removeEventListener("visibilitychange", onVisible),
      this.store.subscribe(() => {
        void this.maybeRegisterBackgroundSync();
        this.trigger(DEBOUNCE_MS);
      }),
    );
    this.interval = setInterval(() => this.trigger(0), PERIODIC_MS);
    this.trigger(0);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.interval) clearInterval(this.interval);
    this.timer = null;
    this.interval = null;
    for (const fn of this.cleanup.splice(0)) fn();
  }

  /** Schedule a sync; a newer request replaces a pending one. */
  private trigger(delayMs: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), delayMs);
  }

  private async run(): Promise<void> {
    this.timer = null;
    if (this.stopped) return;
    const result = await this.engine.syncNow();
    if (this.stopped) return;
    if (result.ok) {
      this.failures = 0;
    } else {
      this.failures += 1;
      this.trigger(backoffDelay(this.failures));
    }
  }

  /** Ask the browser to sync for us when the network returns, even if this tab gets closed first (Chromium only). */
  private async maybeRegisterBackgroundSync(): Promise<void> {
    try {
      if (!("serviceWorker" in navigator) || (await this.store.pendingCount()) === 0) return;
      const registration = await navigator.serviceWorker.ready;
      const withSync = registration as ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } };
      await withSync.sync?.register(SYNC_TAG);
    } catch {
      // Unsupported or blocked: the page-level triggers above still cover it while the app is open.
    }
  }
}
