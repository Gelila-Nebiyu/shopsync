import type { ProductInput } from "./client/local-store";

/** A few everyday shop items (prices are illustrative) so the app can be tried straight away. */
export const SAMPLE_PRODUCTS: ProductInput[] = [
  { name: "Sugar (1 kg)", sku: "SUG-1", priceCents: 13000, unit: "pcs", lowStockAt: 5, initialStock: 24 },
  { name: "Cooking oil (1 L)", sku: "OIL-1", priceCents: 28000, unit: "bottle", lowStockAt: 4, initialStock: 12 },
  { name: "Bread loaf", sku: "BRD-1", priceCents: 2500, unit: "pcs", lowStockAt: 10, initialStock: 30 },
  { name: "Coffee beans (250 g)", sku: "COF-250", priceCents: 18000, unit: "pack", lowStockAt: 3, initialStock: 8 },
  { name: "Bottled water (1.5 L)", sku: "WAT-15", priceCents: 3500, unit: "bottle", lowStockAt: 12, initialStock: 48 },
  { name: "Soap bar", sku: "SOP-1", priceCents: 4000, unit: "pcs", lowStockAt: 6, initialStock: 5 },
  { name: "Pasta (500 g)", sku: "PAS-5", priceCents: 7000, unit: "pack", lowStockAt: 6, initialStock: 18 },
  { name: "Salt (1 kg)", sku: "SAL-1", priceCents: 3000, unit: "pack", lowStockAt: 5, initialStock: 15 },
];
