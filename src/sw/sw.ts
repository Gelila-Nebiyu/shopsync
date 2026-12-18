/// <reference lib="webworker" />
import { LocalStore } from "../lib/client/local-store";
import { HttpTransport, SyncEngine } from "../lib/client/sync-engine";
import { SYNC_TAG } from "../lib/client/constants";
import { classify, extractShellAssets, SHELL_URLS } from "./routing";

declare const __BUILD_ID__: string;
const sw = self as unknown as ServiceWorkerGlobalScope;

const CACHE_PREFIX = "shopsync-shell-";
const CACHE = `${CACHE_PREFIX}${__BUILD_ID__}`;
const NAVIGATION_TIMEOUT_MS = 3000;

/** Background Sync is not in TypeScript's lib yet. */
interface SyncEvent extends ExtendableEvent {
  readonly tag: string;
}

// ------------------------------------------------------------------ install / activate

sw.addEventListener("install", (event) => {
  event.waitUntil(precacheShell().then(() => sw.skipWaiting()));
});

sw.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n.startsWith(CACHE_PREFIX) && n !== CACHE).map((n) => caches.delete(n)));
      await sw.clients.claim();
    })(),
  );
});

async function precacheShell(): Promise<void> {
  const cache = await caches.open(CACHE);
  await cache.addAll(SHELL_URLS);
  // Also cache the build files the home page references, so the very next offline load works.
  const html = await (await cache.match("/"))?.text();
  if (html) {
    await Promise.allSettled(extractShellAssets(html).map((asset) => cache.add(asset)));
  }
}

// ------------------------------------------------------------------ fetch strategies

sw.addEventListener("fetch", (event) => {
  const { request } = event;
  const strategy = classify(new URL(request.url), request, sw.location.origin);
  if (strategy === "bypass") return;

  if (strategy === "navigate") event.respondWith(navigate(request));
  else if (strategy === "immutable") event.respondWith(cacheFirst(request));
  else event.respondWith(staleWhileRevalidate(request, event));
});

async function remember(request: Request | string, response: Response): Promise<void> {
  if (response.ok && response.type === "basic") {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
  }
}

/** Network first so users get updates, but never wait long: on a bad connection use the cached shell. */
async function navigate(request: Request): Promise<Response> {
  const cache = await caches.open(CACHE);
  const cached = (await cache.match(request, { ignoreSearch: true })) ?? (await cache.match("/"));

  const network = fetch(request).then(async (response) => {
    await remember("/", response); // single-page app: every navigation shares one shell
    return response;
  });

  try {
    if (!cached) return await network;
    return await Promise.race([
      network,
      new Promise<Response>((_, reject) => setTimeout(() => reject(new Error("slow network")), NAVIGATION_TIMEOUT_MS)),
    ]);
  } catch {
    network.catch(() => undefined); // let the slow request finish and refresh the cache quietly
    if (cached) return cached;
    return new Response("You are offline and the app has not been installed yet. Connect once to use it offline.", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
}

async function cacheFirst(request: Request): Promise<Response> {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  await remember(request, response);
  return response;
}

async function staleWhileRevalidate(request: Request, event: ExtendableEvent): Promise<Response> {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  const refresh = fetch(request)
    .then(async (response) => {
      await remember(request, response);
      return response;
    })
    .catch(() => undefined);
  if (hit) {
    event.waitUntil(refresh);
    return hit;
  }
  return (await refresh) ?? new Response("Offline", { status: 503 });
}

// ------------------------------------------------------------------ background sync

/**
 * The browser fires this once the connection returns, even if the app is closed.
 * Throwing makes the browser retry later with its own backoff.
 */
sw.addEventListener("sync", (event) => {
  const syncEvent = event as SyncEvent;
  if (syncEvent.tag === SYNC_TAG) syncEvent.waitUntil(flushOutbox());
});

async function flushOutbox(): Promise<void> {
  const store = await LocalStore.open();
  try {
    const result = await new SyncEngine(store, new HttpTransport()).syncNow();
    if (!result.ok) throw new Error(result.error ?? "sync failed");
  } finally {
    store.close();
  }
}

sw.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") void sw.skipWaiting();
});
