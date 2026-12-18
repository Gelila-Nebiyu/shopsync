import { describe, expect, it } from "vitest";
import { HybridClock, formatVersion, isNewer, parseVersion } from "@/lib/clock";
import { isLowStock, isOversold, movementsForSale, pickProduct, saleTotal, stockByProduct } from "@/lib/merge";
import { formatMoney, parseMoney } from "@/lib/money";
import { classify, extractShellAssets } from "@/sw/routing";
import { backoffDelay } from "@/lib/client/sync-engine";
import { product, v } from "./helpers";

describe("hybrid logical clock", () => {
  it("never repeats or goes backwards, even when the wall clock stalls or jumps back", () => {
    let t = 1000;
    const clock = new HybridClock("dev1", () => t);
    const a = clock.tick();
    const b = clock.tick(); // same millisecond
    t = 500; // clock jumped backwards
    const c = clock.tick();
    expect(isNewer(b, a)).toBe(true);
    expect(isNewer(c, b)).toBe(true);
  });

  it("moves past versions seen from other devices", () => {
    const clock = new HybridClock("dev1", () => 1000);
    clock.observe(v(9_000_000, "other"));
    expect(isNewer(clock.tick(), v(9_000_000, "other"))).toBe(true);
  });

  it("restores its position after a restart", () => {
    const first = new HybridClock("dev1", () => 5000);
    const last = first.tick();
    const restarted = new HybridClock("dev1", () => 1, last);
    expect(isNewer(restarted.tick(), last)).toBe(true);
  });

  it("round-trips and compares as plain strings", () => {
    const version = formatVersion(1_800_000_000_000, 7, "abcd1234");
    expect(parseVersion(version)).toEqual({ wall: 1_800_000_000_000, counter: 7, deviceId: "abcd1234" });
    expect(parseVersion("garbage")).toBeNull();
    expect(v(10) < v(11)).toBe(true);
    expect(v(10, "a", 2) > v(10, "a", 1)).toBe(true);
  });
});

describe("merge rules", () => {
  it("last writer wins for products, regardless of arrival order", () => {
    const older = product({ id: "p1", name: "old", version: v(1) });
    const newer = product({ id: "p1", name: "new", version: v(2) });
    expect(pickProduct(older, newer).name).toBe("new");
    expect(pickProduct(newer, older).name).toBe("new");
    expect(pickProduct(undefined, older)).toBe(older);
  });

  it("stock is the order-independent sum of the ledger", () => {
    const m = (delta: number, i: number) => ({
      id: `m${i}`, productId: "p1", delta, reason: "adjust" as const, saleId: null, deviceId: "d", createdAt: new Date().toISOString(),
    });
    const entries = [m(10, 1), m(-3, 2), m(-4, 3)];
    expect(stockByProduct(entries).get("p1")).toBe(3);
    expect(stockByProduct([...entries].reverse()).get("p1")).toBe(3);
  });

  it("derives one deterministic movement per product in a sale", () => {
    const sale = {
      id: "s1", totalCents: 0, deviceId: "d", createdAt: new Date().toISOString(),
      items: [
        { productId: "p1", name: "A", qty: 2, unitPriceCents: 100 },
        { productId: "p1", name: "A", qty: 1, unitPriceCents: 100 },
        { productId: "p2", name: "B", qty: 5, unitPriceCents: 10 },
      ],
    };
    const moves = movementsForSale(sale);
    expect(moves.map((x) => [x.id, x.delta])).toEqual([["s1:p1", -3], ["s1:p2", -5]]);
    expect(saleTotal(sale.items)).toBe(350);
  });

  it("flags oversold and low stock", () => {
    expect(isOversold(-1)).toBe(true);
    expect(isOversold(0)).toBe(false);
    expect(isLowStock(2, 5)).toBe(true);
    expect(isLowStock(-1, 5)).toBe(false);
    expect(isLowStock(9, 5)).toBe(false);
  });
});

describe("money", () => {
  it("formats and parses without float errors", () => {
    expect(formatMoney(12550)).toBe("ETB 125.50");
    expect(formatMoney(5)).toBe("ETB 0.05");
    expect(formatMoney(123456789)).toBe("ETB 1,234,567.89");
    expect(parseMoney("125")).toBe(12500);
    expect(parseMoney("0.1")).toBe(10);
    expect(parseMoney("19.99")).toBe(1999);
    expect(parseMoney("1,200.5")).toBe(120050);
    expect(parseMoney("abc")).toBeNull();
    expect(parseMoney("1.234")).toBeNull();
    expect(parseMoney("-5")).toBeNull();
  });
});

describe("service worker routing", () => {
  const origin = "https://shop.example";
  const get = (path: string, mode = "no-cors") => classify(new URL(path, origin), { method: "GET", mode }, origin);

  it("caches the shell and build files but never the API", () => {
    expect(get("/", "navigate")).toBe("navigate");
    expect(get("/_next/static/chunks/app.js")).toBe("immutable");
    expect(get("/icon-192.png")).toBe("revalidate");
    expect(get("/api/sync")).toBe("bypass");
    expect(get("/sw.js")).toBe("bypass");
    expect(get("/_next/image?url=x")).toBe("bypass");
  });

  it("ignores writes and other origins", () => {
    expect(classify(new URL("/", origin), { method: "POST", mode: "navigate" }, origin)).toBe("bypass");
    expect(classify(new URL("https://cdn.other.com/a.js"), { method: "GET", mode: "no-cors" }, origin)).toBe("bypass");
  });

  it("finds hashed build files in page HTML", () => {
    const html = `<link rel="stylesheet" href="/_next/static/chunks/abc.css"/>
      <script src="/_next/static/chunks/main-123.js" async></script>
      <script src="/_next/static/chunks/main-123.js" async></script>
      <script>self.x="\\"/_next/static/media/font.woff2\\""</script><a href="/about">x</a>`;
    expect(extractShellAssets(html)).toEqual([
      "/_next/static/chunks/abc.css",
      "/_next/static/chunks/main-123.js",
      "/_next/static/media/font.woff2",
    ]);
  });
});

describe("retry backoff", () => {
  it("grows exponentially and is capped", () => {
    expect([0, 1, 2, 3, 4].map((n) => backoffDelay(n))).toEqual([0, 2000, 4000, 8000, 16000]);
    expect(backoffDelay(50)).toBe(60_000);
  });
});
