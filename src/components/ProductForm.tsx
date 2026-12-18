"use client";

import { useState, type FormEvent } from "react";
import { useShop } from "@/lib/client/use-shop";
import { StoreError } from "@/lib/client/local-store";
import { parseMoney } from "@/lib/money";
import type { Product } from "@/lib/models";
import { Button, Card, Field, inputClass } from "./ui";

export function ProductForm({ initial, onDone }: { initial?: Product; onDone: () => void }) {
  const { store, m } = useShop();
  const [name, setName] = useState(initial?.name ?? "");
  const [sku, setSku] = useState(initial?.sku ?? "");
  const [price, setPrice] = useState(initial ? (initial.priceCents / 100).toFixed(2) : "");
  const [unit, setUnit] = useState(initial?.unit ?? "pcs");
  const [lowAt, setLowAt] = useState(String(initial?.lowStockAt ?? 5));
  const [opening, setOpening] = useState("0");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const priceCents = parseMoney(price);
    if (priceCents === null) return setError("Enter a price like 25 or 25.50.");
    const lowStockAt = Number(lowAt);
    const initialStock = Number(opening);
    setBusy(true);
    try {
      await store.saveProduct({ id: initial?.id, name, sku, priceCents, unit, lowStockAt, initialStock: initial ? undefined : initialStock });
      onDone();
    } catch (err) {
      setError(err instanceof StoreError ? err.message : "Could not save the product.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="text-base font-bold">{initial ? m.editProduct : m.addProduct}</h2>
      <form onSubmit={submit} className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Field label={m.name}>
            <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} autoFocus />
          </Field>
        </div>
        <Field label={m.price}>
          <input className={inputClass} value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" required placeholder="0.00" />
        </Field>
        <Field label={m.sku}>
          <input className={inputClass} value={sku} onChange={(e) => setSku(e.target.value)} maxLength={64} />
        </Field>
        <Field label={m.unit}>
          <input className={inputClass} value={unit} onChange={(e) => setUnit(e.target.value)} required maxLength={24} />
        </Field>
        <Field label={m.lowAt}>
          <input className={inputClass} value={lowAt} onChange={(e) => setLowAt(e.target.value)} inputMode="numeric" required />
        </Field>
        {initial ? null : (
          <Field label={m.openingStock}>
            <input className={inputClass} value={opening} onChange={(e) => setOpening(e.target.value)} inputMode="numeric" required />
          </Field>
        )}
        {error ? (
          <p role="alert" className="text-sm text-red-700 sm:col-span-2">
            {error}
          </p>
        ) : null}
        <div className="flex gap-2 sm:col-span-2">
          <Button type="submit" variant="primary" disabled={busy}>
            {m.save}
          </Button>
          <Button onClick={onDone}>{m.cancel}</Button>
        </div>
      </form>
    </Card>
  );
}
