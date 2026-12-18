"use client";

import { useState } from "react";
import { useShop } from "@/lib/client/use-shop";
import { StoreError } from "@/lib/client/local-store";
import { formatMoney } from "@/lib/money";
import { SAMPLE_PRODUCTS } from "@/lib/sample-data";
import type { Product } from "@/lib/models";
import { Badge, Button, Card, inputClass } from "./ui";
import { ProductForm } from "./ProductForm";
import { stockBadge } from "./stock-badge";

export function StockTab() {
  const { snapshot, store, m } = useShop();
  const [form, setForm] = useState<"closed" | "new" | Product>("closed");
  const [restockId, setRestockId] = useState<string | null>(null);
  const [restockQty, setRestockQty] = useState("10");
  const [error, setError] = useState<string | null>(null);

  async function restock(id: string) {
    try {
      await store.adjustStock(id, Number(restockQty), "restock");
      setRestockId(null);
      setError(null);
    } catch (err) {
      setError(err instanceof StoreError ? err.message : "Could not update stock.");
    }
  }

  async function loadSamples() {
    for (const sample of SAMPLE_PRODUCTS) await store.saveProduct(sample);
  }

  return (
    <div className="space-y-3">
      {form === "closed" ? (
        <Button variant="primary" onClick={() => setForm("new")}>
          + {m.addProduct}
        </Button>
      ) : (
        <ProductForm key={form === "new" ? "new" : form.id} initial={form === "new" ? undefined : form} onDone={() => setForm("closed")} />
      )}

      {snapshot.products.length === 0 ? (
        <Card className="text-center">
          <p className="text-lg font-semibold">{m.noProducts}</p>
          <p className="mt-1 text-sm text-slate-600">{m.noProductsHint}</p>
          <Button className="mt-4" onClick={loadSamples}>
            {m.loadSamples}
          </Button>
        </Card>
      ) : (
        <ul className="space-y-2">
          {snapshot.products.map((p) => {
            const qty = snapshot.stock[p.id] ?? 0;
            const badge = stockBadge(qty, p.lowStockAt, m);
            return (
              <li key={p.id}>
                <Card className="!p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold">{p.name}</p>
                      <p className="text-xs text-slate-500">
                        {[p.sku, p.unit].filter(Boolean).join(" · ")} · {formatMoney(p.priceCents)}
                      </p>
                    </div>
                    <Badge tone={badge.tone}>{badge.label}</Badge>
                  </div>

                  {restockId === p.id ? (
                    <div className="mt-3 flex items-end gap-2">
                      <label className="block text-sm">
                        <span className="mb-1 block font-medium text-slate-700">{m.quantity}</span>
                        <input className={`${inputClass} w-28`} value={restockQty} onChange={(e) => setRestockQty(e.target.value)} inputMode="numeric" autoFocus />
                      </label>
                      <Button variant="primary" onClick={() => restock(p.id)}>
                        {m.save}
                      </Button>
                      <Button onClick={() => setRestockId(null)}>{m.cancel}</Button>
                    </div>
                  ) : (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button onClick={() => setRestockId(p.id)}>+ {m.addStock}</Button>
                      <Button variant="ghost" onClick={() => setForm(p)}>
                        {m.edit}
                      </Button>
                      <Button
                        variant="ghost"
                        className="text-red-700 hover:bg-red-50"
                        onClick={() => {
                          if (window.confirm(m.confirmRemove(p.name))) void store.deleteProduct(p.id);
                        }}
                      >
                        {m.remove}
                      </Button>
                    </div>
                  )}
                </Card>
              </li>
            );
          })}
        </ul>
      )}
      {error ? (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}
