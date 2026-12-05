# Changelog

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
