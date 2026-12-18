import { isLowStock, isOversold } from "@/lib/merge";
import type { Messages } from "@/lib/i18n";

export function stockBadge(qty: number, lowStockAt: number, m: Messages): { tone: "green" | "amber" | "red"; label: string } {
  if (isOversold(qty)) return { tone: "red", label: m.oversold(qty) };
  if (isLowStock(qty, lowStockAt)) return { tone: "amber", label: m.lowStock(qty) };
  return { tone: "green", label: m.inStock(qty) };
}
