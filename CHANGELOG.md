# Changelog

## 0.2.4 (2026-12-23)

Documentation only; no code changes.

### Docs

- The install command pins `@electric-sql/pglite` to 0.5 and `@electric-sql/pglite-socket` to 0.2. Without the ranges, npm warned about peer dependencies and Bun installed PGlite 0.6, which isn't supported.
- The compatibility table gives exact Node versions, and says that Payload 4 doesn't run on Node 22.
- The README notes that Payload 4's Local API enforces access control by default.
- The security policy lists `0.2.x` as the supported version, and the docs are edited throughout for clarity.

## 0.2.3 (2026-12-08)

### Fixes

- **`COPY … FROM STDIN` behind a quote can no longer stop the database.** Recognising the statement ignored strings and quoted names, so `SELECT '--'; COPY t FROM STDIN` or `COPY "a;b" FROM STDIN` reached PGlite and stopped it for every client. Strings (including `E'…'` and dollar-quoted bodies), quoted identifiers, nested comments and parenthesised subqueries are now read as Postgres reads them: those statements are refused, and a string or subquery that only mentions `COPY … FROM stdin` is no longer refused.
- **A command started alongside the dev server joins it instead of failing.** A process takes the data directory's lock before its database is up, and records itself only once it is. A second `payload-pglite` in that window failed with `DATABASE_BUSY`; it now waits for the holder to record itself (up to 30 s) and joins it, as when two apps start together under Turborepo.
- **Ctrl+C in `psql` cancels a query waiting for its turn.** Every client used to get the same backend key, and cancel requests were dropped, so a query queued behind another client's transaction couldn't be cancelled. Each client now gets its own key, and cancelling a waiting query fails it with Postgres's own `canceling statement due to user request` (57014), leaving the client connected. A statement already running can't be cancelled: PGlite blocks the process while it runs.

## 0.2.2 (2026-12-07)

Documentation only; no code changes.

### Docs

- The README compares payload-pglite with Docker or local Postgres, a shared cloud database and the SQLite adapter, and lists what makes it different.
- New README examples: seeding while the dev server runs, one seed script for local and staging, monorepos and Turborepo, git worktrees, inspecting with `psql`, a complete per-file test helper with a wipe and reseed, transactions that roll back, CI with no database service, and migrations.
- The command's behavior in each situation, and the API at a glance, as tables.

## 0.2.1 (2026-12-07)

### Fixes

- **`COPY … FROM STDIN` no longer stops the database.** PGlite can't receive COPY data over a connection: its backend failed with `protocol synchronization was lost` and stopped answering every client until the database was restarted, and in-process `query`/`exec` blocked Node.js itself. This was the case in 0.1.0 too. The statement is now refused before it reaches PGlite, over the simple and extended protocols and in `query`/`exec`, with `payload-pglite: COPY FROM STDIN is not supported …`; the database keeps serving every client. Inside a transaction, the refusal fails the transaction like any error. `COPY … TO STDOUT` is unaffected and works.

### Docs

- How it works: what clients share through the single session (settings, temporary tables, named prepared statements), LISTEN/NOTIFY working within one client only, how long a transaction holds other clients, and why COPY FROM STDIN is refused.
- Troubleshooting: entries for the COPY refusal, a dev server waiting on a seed's or `psql`'s transaction, a `NOTIFY` that never reaches another client, and clashing prepared-statement names.
- Development, testing, API reference and the README's compatibility table state the same limits.

### Tests

- New integration suites for COPY out, the COPY FROM STDIN refusal (simple and extended protocol, inside a transaction, in-process), LISTEN/NOTIFY, shared session state, and a long transaction holding Payload past `connectionTimeoutMs` without failing it.
- The Payload contract suite's wait limit is 5 s (was 1 s), so 20 queued requests don't time out on a loaded machine.

## 0.2.0 (2026-12-07)

Seeding and multi-run testing, from [#1](https://github.com/BarakChamo/payload-pglite/issues/1): seed and migrate while the dev server runs, one script for local and deployed databases, SQL next to a running Payload in tests, and fresh databases that always get their schema.

### Features

- **Several clients on one database.** Any number of clients can connect to a PGlite URL at once: a dev server, a seed script, `psql`, a `pg` client in a test. They take turns on PGlite's single session, one transaction or request at a time, through a session proxy in front of the socket. A client that disconnects inside a transaction has it rolled back. Before, the socket served one connection and turned others away (`ECONNRESET`).
- **Seed and migrate while the dev server runs.** A second `payload-pglite` on a data directory that's already open no longer fails with `DATABASE_BUSY`: it joins the running database and says which process it joined. `payload-pglite tsx scripts/seed.ts` and `payload-pglite payload migrate` work with `next dev` still up.
- **`PAYLOAD_PGLITE=off`** makes the command run your command untouched, without PGlite, in any environment, including `NODE_ENV=production`. One `"seed": "payload-pglite tsx scripts/seed.ts"` serves local development and staging, with no wrapper script and no guard against a fallback database.
- **Nested commands share one database.** Inside another `payload-pglite` (`PAYLOAD_PGLITE_URL` already set), the command runs on that database instead of starting a second one.
- **`database.query(sql, params)` and `database.exec(sql)`** on `startPGlite`'s result run SQL in-process while Payload keeps running, to inspect, wipe or prepare tables in tests. They take their turn behind connected clients, refuse to run while a transaction is open instead of deadlocking, and roll back a transaction a call leaves open.
- **A fresh database always gets its schema.** `withPGlite` forces Drizzle's schema push on the first connect to each PGlite database, so a second fresh database in one process (a test that starts over, two suites in one worker) is no longer left without tables. `PAYLOAD_FORCE_DRIZZLE_PUSH=true` is no longer needed in tests. Hot reloads of the same database keep the usual skip.
- **`DATABASE_BUSY` names the holder.** A persistent database records its process, command, start time and URL in `<dataDir>/.payload-pglite.json`. The error message names the process and command, and `PGliteStartError.owner` carries the record, including the URL that joins the running database.

### Changes

- `RunningPGlite.url` now points at the session proxy and carries an `application_name=payload-pglite-<id>` tag that tells databases apart. Treat it as opaque, as before.
- With `NODE_ENV=production`, the refusal message now mentions `PAYLOAD_PGLITE=off`.
- New exported types from `payload-pglite/server`: `PGliteQueryResult` and `PGliteOwner`.

### Docs and examples

- Development: seeding and migrating while the dev server runs, one script for local and deployed, and the shared session.
- Testing: SQL alongside Payload, wiping and re-seeding, schema push without the environment variable, and timeouts and worker counts for many test files in parallel.
- Troubleshooting: entries for the errors as they appear, including `relation "…" does not exist`, `Hook timed out in 10000ms`, `read ECONNRESET` and a seed that wrote to the wrong database.
- How it works: the session proxy, finding a running database, and the schema push on a new database.
- The testing example's helper returns `database` and a `reset()`, and a new test re-runs a seed after a wipe.

### Upgrading

Nothing is required. You can remove `PAYLOAD_FORCE_DRIZZLE_PUSH=true` from test setups, remove root-level wrapper scripts that only existed to add `payload-pglite`, and replace the `payload.destroy()` → `pg.Client` → `TRUNCATE` → new `getPayload` key workaround with `await database.exec(...)`.

## 0.1.0 (2026-12-06)

First release.

### Features

- **`withPGlite(adapter, { url, connectionTimeoutMs })`** fits `@payloadcms/db-postgres` or `@payloadcms/db-vercel-postgres` to an embedded PGlite:
  - one pool connection, and no read replicas;
  - the previous pool drained before a hot reload replaces it, and on `destroy`, for both adapters (the Vercel adapter builds a pool per connect; `db-postgres` keeps one);
  - a call that waits for the connection longer than `connectionTimeoutMs` (30 s) fails with `PGliteConnectionWaitError`, which names the usual cause: a nested Local API call without `req`.
- Without a `url` it returns the adapter itself, so one config serves development and production.
- **`pglitePlugin(options)`** does the same from `plugins`, running first (`order: -100`).
- Refuses, with an explanation: non-Postgres adapters, non-loopback URLs, `forceUseVercelPostgres: true`, and Payload before 3.94.
- **`startPGlite({ dataDir? })`** from `payload-pglite/server` starts PGlite behind a loopback socket, persistent with a directory lock or in memory. It throws `PGliteStartError` (`INVALID_DIRECTORY`, `DATABASE_BUSY`, `DATABASE_UNAVAILABLE`).
- **The `payload-pglite` command** runs any development command with `PAYLOAD_PGLITE_URL` and `DATABASE_URL` set: data in `PAYLOAD_PGLITE_DATA_DIR` (default `.cache/pglite`), signals forwarded, the child's exit code kept, production refused.
- The root entry loads no PGlite code, so deployed configs carry no engine.

### Docs and examples

- Docs: adapters, development, testing, migrations, how it works, troubleshooting, API reference.
- Examples, each tested in CI: a shop with transactional stock (wrapper), a docs site on Vercel Postgres (plugin), a Vitest setup, and migrations through the Payload CLI.
