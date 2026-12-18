"use client";

import { useShop } from "@/lib/client/use-shop";
import { formatMoney } from "@/lib/money";
import { Badge, Card } from "./ui";

export function SalesTab() {
  const { snapshot, m } = useShop();
  const todayKey = new Date().toDateString();
  const today = snapshot.sales.filter((s) => new Date(s.createdAt).toDateString() === todayKey);
  const todayTotal = today.reduce((sum, s) => sum + s.totalCents, 0);
  const pending = new Set(snapshot.pendingSaleIds);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <Card>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{m.salesToday}</p>
          <p className="mt-1 text-2xl font-bold">{formatMoney(todayTotal)}</p>
          <p className="text-xs text-slate-500">{today.length}</p>
        </Card>
        <Card>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{m.allSales}</p>
          <p className="mt-1 text-2xl font-bold">{snapshot.sales.length}</p>
        </Card>
      </div>

      {snapshot.sales.length === 0 ? (
        <p className="py-8 text-center text-sm text-slate-500">{m.noSales}</p>
      ) : (
        <ul className="space-y-2">
          {snapshot.sales.map((s) => (
            <li key={s.id}>
              <Card className="!p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{s.items.map((i) => `${i.qty}× ${i.name}`).join(", ")}</p>
                    <p className="text-xs text-slate-500">
                      {new Date(s.createdAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="font-bold">{formatMoney(s.totalCents)}</p>
                    {pending.has(s.id) ? <Badge tone="amber">{m.pendingTag}</Badge> : null}
                  </div>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
