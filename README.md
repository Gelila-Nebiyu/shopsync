# ShopSync

**An offline-first inventory and sales app for small shops and clinics. It keeps working when the internet drops and syncs to PostgreSQL when the connection returns.**

[![CI](https://github.com/Gelila-Nebiyu/shopsync/actions/workflows/ci.yml/badge.svg)](https://github.com/Gelila-Nebiyu/shopsync/actions/workflows/ci.yml)
![Next.js](https://img.shields.io/badge/Next.js-16-black)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-336791)
![License](https://img.shields.io/badge/license-MIT-green)

![Demo: the shop goes offline, sales carry on, and everything syncs when the connection returns](docs/demo.gif)

> **Live demo:** _add your deployed URL here after following [Deploying](#deploying)._

![Offline, queued and synced states](docs/screenshots/overview.png)

## Why this exists

In many shops and clinics the internet is slow, intermittent, or gone for hours. Most inventory software treats that as an error. ShopSync treats it as the normal case: **every action is saved on the device first**, and the network is only used to share work between devices.

The interesting engineering problem is not "store data in IndexedDB". It is what happens afterwards:

- Two cashiers sell the last bar of soap while both are offline.
- A phone with a wrong clock edits a product.
- A sync request succeeds on the server but the response never reaches the phone.
- The server is restored from a backup.

ShopSync handles each of these deliberately, and each one has a test (see [Testing](#testing)).

## Features

- **Sell, restock, edit and remove products with no connection.** Stock levels and totals update instantly.
- **Automatic sync.** On reconnect, on app open, after every change, and every 30 s, with exponential backoff after failures.
- **Background Sync** (Chromium): the browser can flush the queue after the app is closed, once the network returns.
- **Installable PWA**: opens offline from the home screen, with a service worker caching the app shell.
- **Honest status.** A header pill shows online/offline and how many changes are waiting. Unsynced sales are tagged in the sales list.
- **Multiple devices converge** to identical data, including when they edit the same product.
- **Overselling is shown, not hidden.** If two devices sell the last item offline, stock shows as negative with a red badge.
- **English and Amharic (አማርኛ) interface**, with type-checked translations that cannot go missing. _The Amharic text is a first draft and native-speaker review is welcome._
- **Simulate offline mode** switch in the Sync tab, so reviewers can try the offline behaviour without touching their network settings.

## Quick start

### With Docker (recommended)

```bash
git clone https://github.com/Gelila-Nebiyu/shopsync.git
cd shopsync
docker compose up --build
```

Open <http://localhost:3000>. Compose starts PostgreSQL 16 and the app; the app waits for the database health check and creates its own tables on first start.

### Without Docker

You need Node 20+ and a PostgreSQL database.

```bash
npm install
cp .env.example .env          # then edit DATABASE_URL if needed
npm run build && npm start    # production mode (service worker enabled)
# or: npm run dev             # development (set NEXT_PUBLIC_ENABLE_SW=1 to test the service worker)
```

### Try the offline behaviour

1. Open the app, go to **Stock → Load sample products**.
2. Open the **Sync** tab and tick **Simulate offline mode** (or switch your browser to offline in DevTools → Network).
3. Make a few sales. The header shows **Offline · N waiting to sync** and the sales are tagged _Waiting to sync_.
4. Reload the page while still offline. The app opens and your data is still there.
5. Untick the switch (or go back online). The queue drains and the header returns to **Online · All synced**.
6. For multi-device behaviour, open the app in a second browser profile and watch both converge.

## How it works

```mermaid
flowchart LR
  subgraph Device["Browser / installed PWA"]
    UI["React UI"] -->|every write, one transaction| IDB[("IndexedDB<br/>products · movements · sales<br/>+ outbox")]
    IDB --> UI
    Engine["Sync engine"] <-->|peek / commit| IDB
    SW["Service worker<br/>app-shell cache<br/>Background Sync"] -.->|wakes the engine| Engine
  end
  Engine <-->|"POST /api/sync<br/>ops + cursor ⇄ changes"| API["Next.js API route"]
  API --> Svc["Sync service<br/>idempotent apply · change log"]
  Svc --> PG[("PostgreSQL")]
```

### The sync protocol

One endpoint, one round trip, both directions:

1. The client sends its **outbox** (operations in the order they happened) plus a **cursor**: the last change-log position it has seen.
2. The server applies each operation **idempotently**, each inside its own SQL savepoint, so a bad operation is rejected on its own without blocking the rest.
3. The server replies with `acked` ids, `rejected` ids with reasons, and everything in the `change_log` after the cursor (paged, with `hasMore`).
4. The client, **in a single IndexedDB transaction**, removes acknowledged operations, merges the incoming changes and advances its cursor. If anything fails, nothing is applied and the whole batch is retried.

Because every operation is idempotent and the client only forgets an operation after it has been acknowledged, the system is **at-least-once delivery with exactly-once effect**. A lost response just means the same batch is sent again.

### Conflict resolution

| Data | Strategy | Why |
| --- | --- | --- |
| **Products** (name, price, delete) | Last-writer-wins, decided by a **hybrid logical clock** version | Simple to explain and good enough for a catalogue where edits are rare. Deleting is a soft delete, so a delete and an edit resolve like any two edits. |
| **Stock quantity** | **Never stored as a number.** An append-only ledger of movements (`+restock`, `−sale`, `±adjust`); quantity on hand is `SUM(delta)` | Sums do not depend on order, so two devices selling offline can never overwrite each other's sales. |
| **Sales and movements** | Immutable, keyed by id (movement ids for a sale are derived: `saleId:productId`) | Re-applying the same sale is a no-op. |

**Why a hybrid logical clock instead of `Date.now()`?** Cheap phones often have wrong clocks. With raw timestamps, an edit made on a phone whose clock is an hour slow would lose to older data. An HLC combines wall time with a counter and jumps forward whenever the device sees a newer version from elsewhere, so a device's next edit is always newer than anything it has seen. Versions are fixed-width strings, so plain string comparison orders them in JavaScript _and_ in SQL (`COLLATE "C"`).

### Other details worth knowing

- **Ordered change feed.** Writers take a Postgres advisory lock, so `change_log.seq` order equals commit order and a reader can never advance its cursor past a change it has not seen.
- **Restored backups.** If a device's cursor is ahead of the server, the server restarts the feed from 0. Merging is idempotent, so a full re-download is safe.
- **Rejected operations are surfaced, not retried forever.** Permanent failures (for example a sale for a product the server no longer knows) are dropped from the queue and listed in the Sync tab, so one bad item cannot block everything behind it.
- **Money is integer santim**, never floats.
- **Input is validated twice**: in the browser before queueing, and again with the same Zod schemas on the server.
- **Service worker strategies.** Navigation: network first with a 3 s timeout, then the cached shell. Hashed `/_next/static` files: cache first. `/api/*`: never cached. A new build id per deploy retires old caches. The worker is bundled with esbuild into `public/sw.js` and shares the sync code with the page.
- **Cross-context locking.** The page and the service worker take turns with the Web Locks API so they do not send the same batch twice.

## Testing

```bash
npm test         # 40 tests, about 5 s
npm run check    # lint + typecheck (app and service worker) + tests
```

The server tests run the **real SQL against real PostgreSQL**: [PGlite](https://github.com/electric-sql/pglite) (Postgres compiled to WebAssembly) sits behind the same small interface as the production `pg` pool, so no Docker is needed to run the suite. The client tests run the real IndexedDB code against `fake-indexeddb`, wired to that same server.

What is covered:

- **Server:** idempotent re-sends, late older edits losing, tie-breaking, soft deletes, sale-to-ledger derivation, forged movements refused, bad operations rejected individually, paging, restored-backup cursor reset.
- **Offline behaviour:** work survives an app restart; writes queue while the server is unreachable; a sale the server applied but whose response was lost is **not double-counted**; a permanently rejected operation does not block the queue.
- **Two devices:** both sell the last item offline and nothing is lost; a slow-clock phone's edit still beats the version it was based on; concurrent edits converge identically on both phones and the server; edit-vs-delete ordering; a new device downloads the full paged history.
- **Units:** the clock, merge rules, money maths, service worker routing, retry backoff.

The suite is checked against deliberately introduced bugs (inverting last-writer-wins, making the server non-idempotent, removing the clock's `observe`, ignoring versions in SQL). Each one makes tests fail.

## Project structure

```
src/
  app/api/sync/route.ts     POST endpoint: validation, size limit, error mapping
  app/api/health/route.ts   database health check (used by Docker)
  server/
    schema.ts               PostgreSQL tables (created idempotently on start)
    sync-service.ts         apply operations + pull changes: the heart of the server
    db.ts                   tiny DB interface; pg pool in prod, PGlite in tests
  lib/
    models.ts               Zod schemas = the wire format, shared by client and server
    clock.ts                hybrid logical clock
    merge.ts                pure conflict-resolution rules
    client/
      local-store.ts        IndexedDB: data + outbox, atomic writes
      sync-engine.ts        push/pull loop, single-flight, transport abstraction
      auto-sync.ts          when to sync: online, visibility, timer, backoff
      use-shop.tsx          React provider
  sw/                       service worker source (bundled to public/sw.js)
  components/               UI (Sell, Stock, Sales, Sync tabs)
tests/                      Vitest suites
```

## Continuous integration

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every push and pull request:

1. **Lint, typecheck, test** (Node 22).
2. **Production build.**
3. **Docker Compose smoke test**: starts the full stack, waits for health checks, calls `/api/health`, and makes a real `/api/sync` round trip against PostgreSQL.

## Deploying

Any host that runs a Node server plus PostgreSQL works. A simple free setup:

1. Create a database on [Neon](https://neon.tech) or [Supabase](https://supabase.com) and copy the connection string.
2. Deploy this repo to [Render](https://render.com), [Railway](https://railway.com) or [Fly.io](https://fly.io) as a Node service (build `npm run build`, start `npm start`) or from the included `Dockerfile`, with `DATABASE_URL` set.
3. The service worker needs **HTTPS** (all of the above provide it).
4. Paste the URL into the "Live demo" line above.

## Known limitations

These are deliberate scope decisions for a portfolio project, listed so nobody has to guess:

- **No authentication or multi-shop tenancy.** One deployment is one shop, and anyone with the URL can sync. A real deployment needs sign-in and a `shop_id` on every row.
- **Background Sync is Chromium-only.** Safari and Firefox still sync on app open, on the `online` event and on a timer, but cannot flush after the app is closed.
- **Stock cannot be reserved across devices while offline**, which is the point of the model; oversells are surfaced as negative stock for a human to resolve.
- **Product edits are whole-record last-writer-wins.** Two people editing different fields of the same product at the same moment keep only the later edit.
- **The change log grows forever.** Compaction (snapshot plus truncate) is not implemented.

## Roadmap

- Sign-in and multi-shop support
- Barcode scanning with the camera
- CSV export and a low-stock report
- Field-level merging for product edits
- Playwright end-to-end tests in CI

## License

[MIT](LICENSE)
