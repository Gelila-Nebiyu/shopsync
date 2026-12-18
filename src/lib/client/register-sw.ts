/** Register the service worker. Skipped in `next dev` unless NEXT_PUBLIC_ENABLE_SW=1, because caching makes hot reload confusing. */
export function registerServiceWorker(): void {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
  const enabled = process.env.NODE_ENV === "production" || process.env.NEXT_PUBLIC_ENABLE_SW === "1";
  if (!enabled) return;

  const register = () =>
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .catch((err) => console.warn("[shopsync] service worker registration failed", err));

  // React effects run after hydration, which is usually *after* the window "load" event
  // has already fired, so waiting for "load" alone would silently never register.
  if (document.readyState === "complete") void register();
  else window.addEventListener("load", () => void register(), { once: true });
}
