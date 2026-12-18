"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { messages, type Lang, type Messages } from "../i18n";
import { AutoSync } from "./auto-sync";
import { LocalStore, type Snapshot } from "./local-store";
import { HttpTransport, SwitchableTransport, SyncEngine, type SyncState } from "./sync-engine";

interface ShopContextValue {
  /** False until IndexedDB has opened and the first snapshot is loaded. */
  ready: boolean;
  error: string | null;
  store: LocalStore;
  snapshot: Snapshot;
  syncState: SyncState;
  syncError: string | null;
  /** Browser's own online flag AND the last sync attempt succeeded in reaching the server. */
  online: boolean;
  simulateOffline: boolean;
  setSimulateOffline: (value: boolean) => void;
  syncNow: () => Promise<void>;
  lang: Lang;
  setLang: (lang: Lang) => void;
  m: Messages;
}

type Runtime = { store: LocalStore; engine: SyncEngine; transport: SwitchableTransport };

const ShopContext = createContext<ShopContextValue | null>(null);
const LANG_KEY = "shopsync:lang";

function subscribeOnline(callback: () => void): () => void {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

export function ShopProvider({ children, loading, failed }: { children: ReactNode; loading: ReactNode; failed: (message: string) => ReactNode }) {
  const [runtime, setRuntime] = useState<Runtime | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncState, setSyncState] = useState<SyncState>("idle");
  const [syncError, setSyncError] = useState<string | null>(null);
  const [simulateOffline, setSimulateOfflineState] = useState(false);
  const [lang, setLangState] = useState<Lang>("en");
  const browserOnline = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);

  useEffect(() => {
    let cancelled = false;
    let teardown: () => void = () => undefined;

    (async () => {
      try {
        const store = await LocalStore.open();
        if (cancelled) {
          store.close();
          return;
        }
        const transport = new SwitchableTransport(new HttpTransport());
        const engine = new SyncEngine(store, transport);
        const auto = new AutoSync(engine, store);

        const refresh = async () => {
          const next = await store.loadSnapshot();
          if (!cancelled) setSnapshot(next);
        };
        const stopStore = store.subscribe(() => void refresh());
        const stopEngine = engine.subscribe(() => {
          setSyncState(engine.state);
          setSyncError(engine.lastError);
        });
        teardown = () => {
          auto.stop();
          stopStore();
          stopEngine();
          store.close();
        };

        await refresh();
        if (cancelled) return;
        const savedLang = window.localStorage.getItem(LANG_KEY);
        if (savedLang === "am") setLangState("am");
        setRuntime({ store, engine, transport });
        auto.start();
      } catch (err) {
        console.error("[shopsync] could not open local database", err);
        if (!cancelled) setError("storage");
      }
    })();

    return () => {
      cancelled = true;
      teardown();
    };
  }, []);

  const setSimulateOffline = useCallback(
    (value: boolean) => {
      if (!runtime) return;
      runtime.transport.setOffline(value);
      setSimulateOfflineState(value);
      if (!value) void runtime.engine.syncNow(); // connection "returns": flush the queue straight away
    },
    [runtime],
  );

  const syncNow = useCallback(async () => {
    if (runtime) await runtime.engine.syncNow();
  }, [runtime]);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try {
      window.localStorage.setItem(LANG_KEY, next);
    } catch {
      /* private mode: the choice just will not persist */
    }
  }, []);

  const value = useMemo<ShopContextValue | null>(() => {
    if (!runtime || !snapshot) return null;
    return {
      ready: true,
      error,
      store: runtime.store,
      snapshot,
      syncState,
      syncError,
      online: browserOnline && !simulateOffline && syncState !== "offline",
      simulateOffline,
      setSimulateOffline,
      syncNow,
      lang,
      setLang,
      m: messages[lang],
    };
  }, [runtime, snapshot, error, syncState, syncError, browserOnline, simulateOffline, setSimulateOffline, syncNow, lang, setLang]);

  if (error) return <>{failed(error)}</>;
  if (!value) return <>{loading}</>;
  return <ShopContext.Provider value={value}>{children}</ShopContext.Provider>;
}

export function useShop(): ShopContextValue {
  const ctx = useContext(ShopContext);
  if (!ctx) throw new Error("useShop must be used inside <ShopProvider>");
  return ctx;
}
