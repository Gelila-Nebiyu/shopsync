/** Random id, safe to generate offline. `crypto.randomUUID` needs a secure context (HTTPS or localhost), so fall back if absent. */
export function newId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  c.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Short device id embedded in every version string. */
export function newDeviceId(): string {
  return newId().replace(/-/g, "").slice(0, 8);
}
