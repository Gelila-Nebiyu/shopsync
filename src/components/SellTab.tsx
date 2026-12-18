"use client";

import { useMemo, useState } from "react";
import { useShop } from "@/lib/client/use-shop";
import { StoreError } from "@/lib/client/local-store";
import { formatMoney } from "@/lib/money";
import { Button, Card, Badge, inputClass } from "./ui";
import { stockBadge } from "./stock-badge";

export function SellTab({ onGoToStock }: { onGoToStock: () => void }) {
  const { snapshot, store, m } = useShop();
  const [query, setQuery] = useState("");
  const [cart, setCart] = useState<Map<string, number>>(new Map());
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const byId = useMemo(() => new Map(snapshot.products.map((p) => [p.id, p])), [snapshot.products]);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? snapshot.products.filter((p) => p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)) : snapshot.products;
  }, [snapshot.products, query]);

  // Products removed by a sync while sitting in the cart simply drop out.
  const lines = [...cart].flatMap(([id, qty]) => {
    const product = byId.get(id);
    return product ? [{ product, qty }] : [];
  });
  const total = lines.reduce((sum, l) => sum + l.qty * l.product.priceCents, 0);

  const setQty = (id: string, qty: number) =>
    setCart((prev) => {
      const next = new Map(prev);
      if (qty <= 0) next.delete(id);
      else next.set(id, qty);
      return next;
    });

  const flash = (tone: "ok" | "error", text: string) => {
    setNotice({ tone, text });
    setTimeout(() => setNotice(null), 3500);
  };

  async function checkout() {
    setBusy(true);
    try {
      await store.recordSale(lines.map((l) => ({ productId: l.product.id, qty: l.qty })));
      setCart(new Map());
      flash("ok", m.saleSaved);
    } catch (err) {
      flash("error", err instanceof StoreError ? err.message : "Could not save the sale.");
    } finally {
      setBusy(false);
    }
  }

  if (snapshot.products.length === 0) {
    return (
      <Card className="text-center">
        <p className="text-lg font-semibold">{m.noProducts}</p>
        <p className="mt-1 text-sm text-slate-600">{m.noProductsHint}</p>
        <Button variant="primary" className="mt-4" onClick={onGoToStock}>
          {m.tabStock}
        </Button>
      </Card>
    );
  }

  return (
    <div className="grid gap-4 md:grid-cols-[1fr_20rem]">
      <div className="space-y-3">
        <input
          className={inputClass}
          type="search"
          placeholder={m.search}
          aria-label={m.search}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <ul className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          {visible.map((p) => {
            const qty = snapshot.stock[p.id] ?? 0;
            const badge = stockBadge(qty, p.lowStockAt, m);
            return (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => setQty(p.id, (cart.get(p.id) ?? 0) + 1)}
                  className="flex h-full min-h-28 w-full flex-col justify-between rounded-2xl bg-white p-3 text-left shadow-sm ring-1 ring-slate-200 transition hover:ring-emerald-600 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-emerald-700"
                >
                  <span className="font-semibold leading-snug">{p.name}</span>
                  <span className="mt-2 flex flex-col items-start gap-1">
                    <span className="text-base font-bold text-emerald-800">{formatMoney(p.priceCents)}</span>
                    <Badge tone={badge.tone}>{badge.label}</Badge>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {lines.length > 0 ? (
        // Phones: keep the running total in reach while scrolling the product grid.
        <button
          type="button"
          onClick={() => document.getElementById("cart")?.scrollIntoView({ behavior: "smooth", block: "start" })}
          className="fixed inset-x-3 bottom-16 z-10 flex min-h-12 items-center justify-between rounded-2xl bg-emerald-800 px-4 text-white shadow-lg md:hidden"
        >
          <span className="text-sm font-semibold">{lines.reduce((n, l) => n + l.qty, 0)} · {m.cart}</span>
          <span className="text-base font-bold">{formatMoney(total)}</span>
        </button>
      ) : null}

      <Card className="h-fit scroll-mt-24 md:sticky md:top-20" id="cart">
        <h2 className="text-base font-bold">{m.cart}</h2>
        {lines.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">{m.cartEmpty}</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100">
            {lines.map(({ product, qty }) => {
              const onHand = snapshot.stock[product.id] ?? 0;
              return (
                <li key={product.id} className="py-2">
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-sm font-medium">{product.name}</span>
                    <span className="text-sm font-semibold">{formatMoney(qty * product.priceCents)}</span>
                  </div>
                  <div className="mt-1 flex items-center gap-2">
                    <Button className="!min-h-9 w-9 !px-0" aria-label={`Remove one ${product.name}`} onClick={() => setQty(product.id, qty - 1)}>
                      −
                    </Button>
                    <span className="w-8 text-center text-sm font-semibold" aria-live="polite">
                      {qty}
                    </span>
                    <Button className="!min-h-9 w-9 !px-0" aria-label={`Add one ${product.name}`} onClick={() => setQty(product.id, qty + 1)}>
                      +
                    </Button>
                  </div>
                  {qty > onHand ? <p className="mt-1 text-xs text-amber-800">{m.onlyLeft(onHand)}</p> : null}
                </li>
              );
            })}
          </ul>
        )}
        <div className="mt-3 flex items-center justify-between border-t border-slate-200 pt-3">
          <span className="text-sm font-medium text-slate-600">{m.total}</span>
          <span className="text-xl font-bold">{formatMoney(total)}</span>
        </div>
        <Button variant="primary" className="mt-3 w-full" disabled={lines.length === 0 || busy} onClick={checkout}>
          {m.completeSale}
        </Button>
        <p role="status" aria-live="polite" className={notice?.tone === "error" ? "mt-2 text-sm text-red-700" : "mt-2 text-sm text-emerald-800"}>
          {notice?.text}
        </p>
      </Card>
    </div>
  );
}
