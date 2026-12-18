"use client";

import { useEffect, useState } from "react";
import { ShopProvider, useShop } from "@/lib/client/use-shop";
import { registerServiceWorker } from "@/lib/client/register-sw";
import { messages } from "@/lib/i18n";
import { cx } from "./ui";
import { SellTab } from "./SellTab";
import { StockTab } from "./StockTab";
import { SalesTab } from "./SalesTab";
import { SyncTab } from "./SyncTab";

type Tab = "sell" | "stock" | "sales" | "sync";

export function ShopApp() {
  useEffect(() => registerServiceWorker(), []);
  return (
    <ShopProvider
      loading={<p className="p-8 text-center text-slate-600">{messages.en.startingUp}</p>}
      failed={() => (
        <p role="alert" className="p-8 text-center text-red-700">
          {messages.en.storageError}
        </p>
      )}
    >
      <Shell />
    </ShopProvider>
  );
}

function Shell() {
  const [tab, setTab] = useState<Tab>("sell");
  const { m, lang, setLang, online, snapshot, syncState } = useShop();

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "sell", label: m.tabSell },
    { id: "stock", label: m.tabStock },
    { id: "sales", label: m.tabSales },
    { id: "sync", label: m.tabSync },
  ];

  const status =
    syncState === "syncing"
      ? { tone: "bg-sky-500", text: m.syncing }
      : syncState === "error"
        ? { tone: "bg-amber-500", text: m.syncProblem }
        : !online
          ? { tone: "bg-slate-500", text: snapshot.pendingCount > 0 ? `${m.offline} · ${m.waiting(snapshot.pendingCount)}` : `${m.offline} · ${m.offlineSaved}` }
          : snapshot.pendingCount > 0
            ? { tone: "bg-amber-500", text: m.waiting(snapshot.pendingCount) }
            : { tone: "bg-emerald-600", text: `${m.online} · ${m.allSynced}` };

  return (
    <div className="mx-auto flex min-h-dvh max-w-4xl flex-col pb-20 md:pb-6">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 px-4 py-3 backdrop-blur">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-extrabold leading-none text-emerald-800">{m.appName}</h1>
            <p className="text-xs text-slate-500">{m.tagline}</p>
          </div>
          <button
            type="button"
            onClick={() => setLang(lang === "en" ? "am" : "en")}
            className="min-h-11 rounded-xl px-3 text-sm font-semibold text-slate-700 ring-1 ring-inset ring-slate-300 hover:bg-slate-50"
          >
            {m.language}
          </button>
        </div>
        <button
          type="button"
          onClick={() => setTab("sync")}
          role="status"
          aria-live="polite"
          className="mt-2 inline-flex items-center gap-2 rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-800"
        >
          <span className={cx("size-2.5 rounded-full", status.tone)} aria-hidden />
          {status.text}
        </button>
      </header>

      <nav
        aria-label="Sections"
        className="fixed inset-x-0 bottom-0 z-10 grid grid-cols-4 border-t border-slate-200 bg-white md:static md:mx-4 md:mt-4 md:inline-grid md:w-fit md:rounded-2xl md:border md:p-1"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-current={tab === t.id ? "page" : undefined}
            onClick={() => setTab(t.id)}
            className={cx(
              "min-h-14 px-3 text-sm font-semibold md:min-h-10 md:rounded-xl",
              tab === t.id ? "bg-emerald-700 text-white" : "text-slate-700 hover:bg-slate-100",
            )}
          >
            {t.label}
          </button>
        ))}
      </nav>

      <main className="flex-1 px-4 py-4">
        {tab === "sell" && <SellTab onGoToStock={() => setTab("stock")} />}
        {tab === "stock" && <StockTab />}
        {tab === "sales" && <SalesTab />}
        {tab === "sync" && <SyncTab />}
      </main>
    </div>
  );
}
