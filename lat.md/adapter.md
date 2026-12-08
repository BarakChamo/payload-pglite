# Adapter

How the root entry fits one of Payload's own Postgres adapters to an embedded PGlite without replacing it, and why each change is needed.

All of this lives in the engine-free root entry ([[architecture#Two entries, one boundary]]); none of it runs when no PGlite URL is given.

## withPGlite

[[src/adapter.ts#withPGlite]] wraps `postgresAdapter(...)` or `vercelPostgresAdapter(...)`; with a URL, its `init` returns an adapter fitted to one connection.

Without `url` it returns the adapter object itself. With `url`, it requires `adapter.name === 'postgres'` and returns a copy whose `init` calls the original `init`, checks the result with [[src/adapter.ts#assertSupported]], then applies [[src/adapter.ts#fitToPGlite]]. Wrapping `init` rather than the factory is what lets it see the initialised adapter's real options and internals.

Fitting changes exactly these things (see [[docs/adapters.md]] for the user-facing table):

- `poolOptions.connectionString` becomes the PGlite URL, overriding any configured `DATABASE_URL`, so development never touches a shared database.
- `poolOptions.max` becomes `1`: PGlite serves one transaction at a time, so a second pooled connection would only wait silently. A nested Local API call that forgot `req` then fails loudly ([[adapter#Explained connection waits]]) instead of hanging.
- `poolOptions.connectionTimeoutMillis` becomes `connectionTimeoutMs`.
- `readReplicaOptions` is dropped, since each replica opens another pool.
- `connect` and `destroy` are wrapped to drain pools ([[adapter#Reconnect and destroy]]) and force the first schema push ([[adapter#First schema push]]).

All other pool options, schema, `push`, migrations and transactions remain the adapter's own behavior.

### Refused configurations

Settings PGlite cannot serve are refused with explanatory errors instead of failing obscurely later.

- A non-Postgres adapter with a URL: `TypeError` when `withPGlite` is called.
- `forceUseVercelPostgres: true`: refused at init, because it routes queries through Neon's WebSocket driver.
- Payload before 3.94: detected at init by the absence of `findDocumentLocks` on the adapter (see [[architecture#Compatibility]]).

## Option validation

[[src/options.ts#resolveOptions]] validates options with plain checks, not a schema library, because the root entry must stay dependency-free.

A URL must parse, use `postgres:`/`postgresql:`, and have host `127.0.0.1`, `localhost` or `[::1]` ([[src/options.ts#LOOPBACK_HOSTS]]). `connectionTimeoutMs` must be a positive integer, defaulting to [[src/options.ts#DEFAULT_CONNECTION_TIMEOUT_MS]]. Error messages never repeat the URL, because it can carry credentials ([[tests#Production safety#Keeps credentials out of option errors]]).

## Plugin form

[[src/plugin.ts#pglitePlugin]] applies [[src/adapter.ts#withPGlite]] to `config.db` and is otherwise identical.

It validates options eagerly when created, carries [[src/plugin.ts#PGLITE_PLUGIN_SLUG]] for cross-plugin discovery, and runs at `order: -100` so plugins that read or wrap `config.db` see the fitted adapter.

## Reconnect and destroy

Next.js hot reloads call `connect` again; the wrapper drains the old pool first so the new one can get PGlite's single connection.

The two adapters differ, verified against their behavior in [[test/unit/adapter-lifecycle.test.ts]]:

- `db-vercel-postgres` builds a new pool on every `connect`. The wrapper drains the previous `drizzle.$client` before reconnecting ([[tests#Adapter fit#Drains the previous pool before a reconnect]]).
- `db-postgres` keeps its pool across connects, and its own `destroy` does not end it. The wrapper leaves a kept pool alone on reconnect, drains it on `destroy`, and clears `pool` so the next `connect` builds a fresh one ([[tests#Adapter fit#Destroy drains and forgets a kept pool]]).

[[src/pool.ts#drainPool]] waits for every pool `remove` event after `end()`, because node-postgres's `end()` resolves before its sockets finish closing; a reconnect racing those sockets would wait on the connection.

Pools are recognised by shape ([[src/pool.ts#isLocalPool]]), not `instanceof`: the adapter creates them from its own pinned copy of `pg`, which may differ from any copy this package could import.

## Explained connection waits

A call that waits longer than `connectionTimeoutMs` for the one connection fails with [[src/pool.ts#PGliteConnectionWaitError]], which names the usual cause.

In development, such a wait almost always means a nested Local API call inside a hook or transaction that did not pass `req`, so it waits for a connection its own caller holds. [[src/pool.ts#explainConnectionWaits]] patches the pool instance's `connect` (pg-pool offers no hook for queued waits) in both callback and promise styles, and replaces only the message equal to [[src/pool.ts#QUEUED_WAIT_TIMEOUT]]; the original error becomes `cause`. Instrumentation is idempotent per pool via a `WeakSet`, so a kept pool is not wrapped twice across reconnects.

This timeout only covers waiting for the pool's connection. A client that already holds its connection but waits for the session (another client's long transaction) is not timed out ([[tests#Payload end to end#A long transaction elsewhere delays Payload without failing it]]).

## First schema push

The first connect to each PGlite database forces Drizzle's development schema push, so every fresh database gets its tables.

Payload's Postgres adapters remember the last schema they pushed, process-wide, and skip an identical push. That keeps hot reloads fast but would leave a second fresh database in the same process (a test that starts over, two suites in one worker) with no tables. [[src/push.ts#withFirstPushForced]] sets `PAYLOAD_FORCE_DRIZZLE_PUSH=true` around the first connect to each URL and restores the previous value afterwards, even when first connects overlap.

Databases are told apart by URL, and every started database's URL carries a random `application_name=payload-pglite-<id>` tag ([[engine#Starting a database]]), so a reused port never looks like a database already pushed to. A failed connect is not recorded, so the next attempt forces again ([[tests#Adapter fit#Retries the forced push after a failed connect]]).
