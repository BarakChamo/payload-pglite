# Architecture

payload-pglite runs Payload CMS on a real PostgreSQL (PGlite, Postgres compiled to WebAssembly) for development, tests and CI, through Payload's own Postgres adapter.

Payload's adapter speaks the Postgres wire protocol to a loopback socket, as it would to a server. Nothing in the adapter is replaced; [[adapter#withPGlite]] only reshapes its pool settings and lifecycle to fit one embedded session.

## Purpose

Give every checkout its own disposable Postgres with nothing to install, while running the same adapter, SQL, Drizzle schema and migrations as production.

The alternatives it replaces are Docker or a local Postgres (setup, shared state between worktrees), a shared cloud database (collisions, no per-test isolation) and Payload's SQLite adapter (a different database and adapter than production). See [[README.md]] for the user-facing comparison.

It is explicitly **not** for production: one process, one session, no network exposure, and no model of production concurrency (row locks, isolation anomalies and deadlocks between transactions cannot occur when transactions take turns).

## Two entries, one boundary

The package splits into an engine-free root entry that ships in deployed configs, and an engine entry that only development and tests import.

- **Root entry** [[src/index.ts]] exports [[src/adapter.ts#withPGlite]], [[src/plugin.ts#pglitePlugin]], [[src/plugin.ts#PGLITE_PLUGIN_SLUG]] and [[src/pool.ts#PGliteConnectionWaitError]]. It must never import `@electric-sql/*`, `proper-lockfile` or `node:*`, so a bundler tracing a production Payload config pulls in a few kilobytes of plain JavaScript. See [[tests#Production safety#Root entry never loads the engine]].
- **Server entry** [[src/exports/server.ts]] (`payload-pglite/server`) exports [[src/server.ts#startPGlite]] and [[src/server.ts#PGliteStartError]]. It loads PGlite lazily, by dynamic import, only when a database starts.
- **The command** [[src/bin.ts]] is the `payload-pglite` executable, built on the server entry. See [[launcher]].

`@electric-sql/pglite` and `@electric-sql/pglite-socket` are optional peer dependencies; `proper-lockfile` is the only runtime dependency. These are ground rules in [[CONTRIBUTING.md]].

## Runtime topology

One process owns PGlite and exposes it on loopback; every Postgres client, including Payload, connects through a session proxy that serializes them.

A running database is a stack of four layers inside one Node.js process, started by [[src/server.ts#startPGlite]]:

1. **PGlite**: the engine, in memory or persisted to a data directory (default `.cache/pglite`).
2. **Socket server**: `PGLiteSocketServer` from `@electric-sql/pglite-socket`, translating the wire protocol to PGlite calls on an OS-assigned loopback port.
3. **Session proxy**: [[engine#Session proxy]], the only client of the socket server, which gives the one session to one client at a time.
4. **Directory lock and owner record**: [[engine#Directory ownership]], so a second process can detect and join the database instead of corrupting it.

Payload connects through the proxy's URL with a pool capped at one connection. Other tools (seed scripts, `payload migrate`, `psql`) connect to the same URL and take turns. In-process callers use `query` and `exec`, which take turns through the same [[src/gate.ts#SessionGate]].

## Production stays untouched

Production safety is decided once, when the config is built: no PGlite URL means the adapter object is returned unchanged.

- [[src/adapter.ts#withPGlite]] returns its argument itself when `url` is absent; [[src/plugin.ts#pglitePlugin]] returns the config itself. See [[tests#Production safety#Passes the adapter through without a URL]].
- A URL is accepted only if it is `postgres://` or `postgresql://` on a loopback host ([[src/options.ts#resolveOptions]]), so a production URL cannot be mistaken for PGlite.
- The command refuses `NODE_ENV=production` unless `PAYLOAD_PGLITE=off` ([[launcher#Database resolution]]).

## Compatibility

Supports Payload 3 (at least 3.94) and Payload 4, on `@payloadcms/db-postgres` and `@payloadcms/db-vercel-postgres`.

Payload 3.94 is the floor because it added the transaction-aware document-lock lookup (`findDocumentLocks`) that a single connection needs; without it, lock reads outside the request's transaction would deadlock. CI runs every suite on both Payload majors ([[scripts/test-payload3.sh]]).

The peer ranges in [[package.json]] allow PGlite 0.5 (from 0.5.14) and pglite-socket 0.2 (from 0.2.17), not PGlite 0.6, so the documented install command pins both. Payload 4 needs Node 24 or 26; Node 22 is supported for Payload 3, and CI runs only the unit tests on it.

Pinned versions and results are recorded in [[TESTING.md]].
