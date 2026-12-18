/**
 * Pure helpers for the service worker, kept separate so they can be unit-tested
 * in Node without a browser.
 */

/** Pages and files fetched at install so the app can open with no connection at all. */
export const SHELL_URLS = ["/", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png"];

export type Strategy =
  /** Do not touch: API calls, non-GET requests, other origins. */
  | "bypass"
  /** Page loads: network first, fall back to the cached app shell. */
  | "navigate"
  /** Hashed build files under /_next/static: never change, so cache first. */
  | "immutable"
  /** Everything else same-origin (icons, manifest): serve cached, refresh in the background. */
  | "revalidate";

export function classify(url: URL, request: { method: string; mode: string }, ownOrigin: string): Strategy {
  if (request.method !== "GET") return "bypass";
  if (url.origin !== ownOrigin) return "bypass";
  if (url.pathname.startsWith("/api/")) return "bypass";
  if (url.pathname === "/sw.js") return "bypass";
  if (request.mode === "navigate") return "navigate";
  if (url.pathname.startsWith("/_next/static/")) return "immutable";
  if (url.pathname.startsWith("/_next/")) return "bypass"; // dev server, image optimiser, RSC endpoints
  return "revalidate";
}

/**
 * Find the hashed JS/CSS/font files a page needs, so they can be cached at install time.
 * Without this, the very first visit would only cache them after the page had already
 * loaded them, and an immediate offline reload could fail.
 */
export function extractShellAssets(html: string): string[] {
  const found = new Set<string>();
  const pattern = /\/_next\/static\/[^"'\s)\\<>]+\.(?:js|css|woff2?)/g;
  for (const match of html.matchAll(pattern)) found.add(match[0]);
  return [...found];
}
