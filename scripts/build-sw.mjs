// Bundles src/sw/sw.ts (plus the shared sync code it imports) into public/sw.js.
// The service worker is built separately because Next.js does not bundle workers.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

await build({
  entryPoints: [`${root}src/sw/sw.ts`],
  outfile: `${root}public/sw.js`,
  bundle: true,
  format: "iife",
  target: "es2020",
  minify: true,
  sourcemap: false,
  legalComments: "none",
  // A new id per build makes browsers install the new worker and drop the old cache.
  define: { __BUILD_ID__: JSON.stringify(Date.now().toString(36)) },
  logLevel: "info",
});
