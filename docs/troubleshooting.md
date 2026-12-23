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

**Other causes.** A transaction you opened yourself (`payload.db.beginTransaction()`) and never committed or rolled back, or another client (a `psql` session, a seed script) keeping a transaction open on the shared session.

## `PGliteStartError: DATABASE_BUSY`

> Process 4123 (payload-pglite next dev, started 2026-12-07T10:02:11.000Z) is using this PGlite directory. Stop it, or use another directory.

Another process has the directory open: a dev server in another terminal, a stuck process, or a test run. The message names it when it recorded itself (payload-pglite 0.2 or later); otherwise it starts with "Another process".

The `payload-pglite` command doesn't fail here: it joins the running database and prints `using the database already open in process …`. `startPGlite({ dataDir })` in your own code does throw; the error's `owner.url` reaches the running database, if your script can use that instead.

After a hard crash (`kill -9`, a power cut), the lock is considered stale after about ten seconds and the next start takes it over. Never delete the `.lock` folder of a process that is still running.

## `PGliteStartError: DATABASE_UNAVAILABLE`

> The PGlite database could not be started.

The engine or socket failed to start; the underlying error is the `cause`. Common reasons:

- `@electric-sql/pglite` or `@electric-sql/pglite-socket` isn't installed. Install both as dev dependencies: `npm install --save-dev @electric-sql/pglite@0.5 @electric-sql/pglite-socket@0.2`.
- The data directory path is a file, or not writable.
- The data was written by an incompatible PGlite version (0.6, which payload-pglite doesn't support, moved to Postgres 19). PGlite's on-disk format follows Postgres major versions; after a PGlite upgrade that changes it, delete the directory and let push or migrations rebuild it.

## `TypeError: withPGlite: expected a Payload Postgres adapter …`

A PGlite URL is set but `db` is SQLite, MongoDB or another adapter. Use `postgresAdapter` or `vercelPostgresAdapter`, or don't pass a PGlite URL to that config.

## `TypeError: … the PGlite URL must be a postgres:// URL on 127.0.0.1, localhost or [::1]`

`url` is set to something that isn't the PGlite socket: often a production `DATABASE_URL` passed by mistake. Pass `PAYLOAD_PGLITE_URL`, which only the `payload-pglite` command sets, or `url` from `startPGlite()`.

## `Error: withPGlite: forceUseVercelPostgres …`

`vercelPostgresAdapter({ forceUseVercelPostgres: true })` routes queries through Neon's WebSocket driver, which can't reach PGlite. Leave it off in development, for example `forceUseVercelPostgres: process.env.NODE_ENV === 'production'`.

## `TypeError: withPGlite: this Payload version reads document locks outside …`

Payload before 3.94 checks document locks on a separate connection, which waits forever with only one. Upgrade Payload to 3.94 or later.

## `payload-pglite: refusing to run with NODE_ENV=production`

The command is for development, tests and CI. Run production on Postgres, without the command. If the same script runs locally and on a deployed environment, set `PAYLOAD_PGLITE=off` on the deployed one: the command then runs your script untouched. See [Development](development.md#one-script-local-and-deployed).

## A seed run on its own wrote to the wrong database

The script ran without `payload-pglite`, so your config fell back to whatever `DATABASE_URL` it found: a SQLite file, a shared database. Start the script itself with `payload-pglite` (`"seed": "payload-pglite tsx scripts/seed.ts"`), and set `PAYLOAD_PGLITE=off` where it should use the real database. See [Development](development.md#one-script-local-and-deployed).

## `relation "…" does not exist` in a fresh test database

A second Payload with the same collections in one process skipped its schema push: Payload's adapters remember the last schema they pushed, process-wide. payload-pglite 0.2 and later force the push on the first connect to each new database; upgrade, or on 0.1 set `PAYLOAD_FORCE_DRIZZLE_PUSH=true` in tests. See [Testing](testing.md#schema-push).

If the config sets `push: false`, the database gets its tables only from migrations: run `payload.db.migrate()` after Payload starts.

## `Hook timed out in 10000ms`

Starting PGlite and pushing Payload's schema took longer than Vitest's default hook timeout, usually because many test files boot at once. Raise `hookTimeout`; see [Testing](testing.md#many-test-files-in-parallel).

## `read ECONNRESET` or `Too many connections` from a second client

payload-pglite 0.1 served one connection at a time, so a `pg` client opened next to a running Payload was turned away. From 0.2 any number of clients connect and take turns; upgrade. In tests, `database.query` and `database.exec` run SQL without a connection at all; see [Testing](testing.md#sql-alongside-payload).

## `payload-pglite: COPY FROM STDIN is not supported`

A client, or `query`/`exec`, sent `COPY … FROM STDIN`: `psql`'s `\copy … from`, `pg-copy-streams`, a plain-text `pg_dump` with data, a seed tool that bulk-loads. PGlite can't receive COPY data over a connection, and trying would stop the database for every client, so it is refused before it reaches PGlite. The database keeps running. Load the rows with `INSERT` (multi-row `VALUES` for speed). Exporting with `COPY … TO STDOUT` works. Before 0.2.1, the same statement hung the database until it was restarted.

## The dev server waits while a seed or `psql` runs

Another client is inside a transaction, and PGlite runs one at a time: the dev server's queries wait until it commits or rolls back. `connectionTimeoutMs` doesn't fail them, because the dev server already has its connection. Keep seed transactions short, and end transactions you open in `psql`. A `psql` query stuck waiting behind such a transaction can be cancelled with Ctrl+C.

## A `NOTIFY` from a script never reaches the dev server's `LISTEN`

Clients share PGlite's one session, and a notification goes back to the connection that ran `NOTIFY`, never to another client. LISTEN/NOTIFY works within a single client only. Use it against a real Postgres, or call the dev server over HTTP.

## `prepared statement "…" already exists`

Two clients prepared statements under the same name, which share one session in PGlite. Use different names, or unnamed statements (node-postgres's default).

## `does not provide an export named 'MigrateDownArgs'`

A generated migration imports types as values and your `tsconfig.json` sets `verbatimModuleSyntax`; see [Migrations](migrations.md#generated-files-and-verbatimmodulesyntax).

## The dev server hangs on start

- Push is waiting for an answer to a data-loss prompt in the terminal: answer it, or delete the data directory.
- Another client holds the session inside a transaction (an open `psql` after `BEGIN`, a seed script in the middle of a long transaction). Commit, or stop it.

## Resetting the database

Stop the command, delete the data directory (`.cache/pglite` by default) and start again. Push, or `payload migrate`, rebuilds the schema.

To empty the tables but keep the schema, without stopping the dev server, truncate them through a client that joins it, such as `payload-pglite sh -c 'psql "$DATABASE_URL"'`; [Testing](testing.md#wiping-and-re-seeding) has a statement that truncates every table.
