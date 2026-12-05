# Troubleshooting

## `PGliteConnectionWaitError`

> A database call waited 30000 ms for PGlite's only connection. Another operation is holding it …

**Cause.** Almost always a Local API call inside a hook (or inside code that runs during another operation) that doesn't pass `req`:

```ts
// ❌ waits for the connection its own request holds
afterChange: [
	async ({ doc, req }) => {
		await req.payload.create({ collection: 'audits', data: { note: doc.id } })
	},
]

// ✅ joins the request's transaction
afterChange: [
	async ({ doc, req }) => {
		await req.payload.create({ collection: 'audits', data: { note: doc.id }, req })
	},
]
```

The outer operation holds the only connection inside its transaction; the inner call asks the pool for a connection and waits for one that won't be free until the outer operation finishes, which is waiting for the inner call. In production the inner call takes another pooled connection and runs outside the transaction, which is a bug of its own: it can't see the outer operation's uncommitted writes, it isn't rolled back with them, and it can wait on rows they have locked.

**Fix.** Pass `req` to every Local API call made during another operation. The error's stack trace points at the call that waited.

**Other causes.** A transaction you opened yourself (`payload.db.beginTransaction()`) and never committed or rolled back, or a second client (a `psql` session, a script with its own `pg` pool) holding the connection.

## `PGliteStartError: DATABASE_BUSY`

> Another process is using this PGlite directory. Stop it, or use another directory.

Another `payload-pglite` (or `startPGlite({ dataDir })`) has the directory open: a dev server still running in another terminal, a stuck process, or a test run. Stop it, or use another directory with `PAYLOAD_PGLITE_DATA_DIR`.

After a hard crash (`kill -9`, a power cut), the lock is considered stale after about ten seconds and the next start takes it over. Never delete the `.lock` folder of a process that is still running.

## `PGliteStartError: DATABASE_UNAVAILABLE`

> The PGlite database could not be started.

The engine or socket failed to start; the underlying error is the `cause`. Common reasons:

- `@electric-sql/pglite` or `@electric-sql/pglite-socket` isn't installed. Install both as dev dependencies.
- The data directory path is a file, or not writable.
- The data was written by an incompatible PGlite version. PGlite's on-disk format follows Postgres major versions; after a PGlite upgrade that changes it, delete the directory and let push or migrations rebuild it.

## `TypeError: withPGlite: expected a Payload Postgres adapter …`

A PGlite URL is set but `db` is SQLite, MongoDB or another adapter. Use `postgresAdapter` or `vercelPostgresAdapter`, or don't pass a PGlite URL to that config.

## `TypeError: … the PGlite URL must be a postgres:// URL on 127.0.0.1, localhost or [::1]`

`url` is set to something that isn't the PGlite socket: often a production `DATABASE_URL` passed by mistake. Pass `PAYLOAD_PGLITE_URL`, which only the `payload-pglite` command sets, or `url` from `startPGlite()`.

## `Error: withPGlite: forceUseVercelPostgres …`

`vercelPostgresAdapter({ forceUseVercelPostgres: true })` routes queries through Neon's WebSocket driver, which can't reach PGlite. Leave it off in development, for example `forceUseVercelPostgres: process.env.NODE_ENV === 'production'`.

## `TypeError: withPGlite: this Payload version reads document locks outside …`

Payload before 3.94 checks document locks on a separate connection, which waits forever with only one. Upgrade Payload to 3.94 or later.

## `payload-pglite: refusing to run with NODE_ENV=production`

The command is for development, tests and CI. Run production on Postgres, without the command.

## Tables are missing in a fresh test database

A second Payload with the same collections in one process skipped its schema push: Payload's adapters remember the last schema they pushed, process-wide. Set `PAYLOAD_FORCE_DRIZZLE_PUSH=true` in tests; see [Testing](testing.md#schema-push).

## `does not provide an export named 'MigrateDownArgs'`

A generated migration imports types as values and your `tsconfig.json` sets `verbatimModuleSyntax`; see [Migrations](migrations.md#generated-files-and-verbatimmodulesyntax).

## The dev server hangs on start

- Push is waiting for an answer to a data-loss prompt in the terminal: answer it, or delete the data directory.
- A client other than the dev server holds the connection (an open `psql`, a seed script still running). Close it.

## Resetting the database

Stop the command, delete the data directory (`.cache/pglite` by default) and start again. Push, or `payload migrate`, rebuilds the schema.
