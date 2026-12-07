# Testing

`startPGlite()` from `payload-pglite/server` starts a Postgres in-process, in under a second. Give each test file its own database, boot Payload on it through your real adapter, and your tests run the SQL, transactions and constraints production runs.

## A Payload per test file

```ts
// test/payload.ts
import { postgresAdapter } from '@payloadcms/db-postgres'
import { buildConfig, getPayload } from 'payload'
import { withPGlite } from 'payload-pglite'
import { startPGlite } from 'payload-pglite/server'

import { collections } from '../src/collections'

export async function startTestPayload() {
	const database = await startPGlite()
	const config = await buildConfig({
		collections: collections(),
		db: withPGlite(postgresAdapter({ pool: {} }), { url: database.url, connectionTimeoutMs: 5000 }),
		secret: 'test-secret',
	})
	const payload = await getPayload({ key: crypto.randomUUID(), config })
	return {
		payload,
		database, // database.query / database.exec: SQL alongside Payload, see below
		stop: async () => {
			await payload.destroy() // first: hands the connection back
			await database.close()
		},
	}
}
```

```ts
// vitest.config.ts
export default defineConfig({
	// Booting Payload pushes its whole schema into a fresh database: allow more than Vitest's 10 s
	test: { hookTimeout: 60_000, testTimeout: 30_000 },
})
```

```ts
// src/orders.test.ts
let app: Awaited<ReturnType<typeof startTestPayload>>

beforeAll(async () => {
	app = await startTestPayload()
})
afterAll(async () => {
	await app.stop()
})

test('an order takes stock', async () => {
	// app.payload.create(...)
})
```

The [testing example](../examples/testing) is a complete version, with a moderation hook, a rollback, a seed run again after a wipe and the forgotten-`req` case.

Things to get right:

- **A unique `key` for `getPayload`.** Payload caches one instance per key; without one, a second file in the same worker would get the first file's Payload.
- **Destroy Payload before closing the database.** `destroy` drains the pool; closing the database first leaves the pool talking to nothing.
- **A fresh `collections` array per config.** `buildConfig` adds Payload's own collections to the array you give it, so share a function that builds the array, not the array.
- **A short `connectionTimeoutMs`** (1–5 s), so a hook that forgets `req` fails the test quickly with `PGliteConnectionWaitError` instead of at the 30 s default.
- **A longer `hookTimeout`.** Vitest's default 10 s is enough for one file, but not for a dozen booting Payload at once; see [Many test files in parallel](#many-test-files-in-parallel).

## Schema push

Every new database gets Payload's schema pushed when Payload connects, including a second or third fresh database in the same process: two `describe` blocks with their own databases, a test that wipes by starting a new database, or a runner without per-file isolation.

Payload's Postgres adapters remember the last schema they pushed, process-wide, and skip a push that matches it. `withPGlite` forces the push on the first connect to each PGlite database, so that skip never leaves a fresh database empty; hot reloads of the same database keep the skip. Before payload-pglite 0.2 this took `PAYLOAD_FORCE_DRIZZLE_PUSH=true`; it is no longer needed, and setting it does no harm.

If your tests run migrations instead (`push: false` and `payload.db.migrate()`), none of this applies.

## In memory or on disk

| `startPGlite(...)`         | Use it for                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| `startPGlite()`            | Tests: in memory, nothing to clean up, gone on `close()`                                    |
| `startPGlite({ dataDir })` | Tools and suites that reopen a database: persistent, locked to one process while it is open |

Give each test file its own database: Payload holds a connection, and tests that share a database share its data. Test files can run in parallel, each with its own database.

## SQL alongside Payload

`database.query` and `database.exec` run SQL inside the test process, while Payload stays up, with no connection to open:

```ts
const { rows } = await database.query<{ title: string }>('SELECT title FROM posts WHERE id = $1', [
	id,
])
await database.exec('UPDATE posts SET title = upper(title)')
```

They take their turn behind Payload's queries. Call them between Payload operations: with a transaction open (one you began with `payload.db.beginTransaction()` and haven't ended), they throw instead of waiting for it. They refuse `COPY … FROM STDIN`, which would block the test process; insert fixture rows with `INSERT` instead.

Any other client can connect to `database.url` too, at the same time as Payload: a `pg` client, a tool under test, a second Payload. They take turns on PGlite's one session, a transaction at a time.

## Wiping and re-seeding

To test a seed, an import or anything else that must behave after the database is emptied, wipe the tables in place rather than restarting Payload:

```ts
/** @description Empties every table but the migration log, and restarts ids. */
const WIPE = `DO $$ DECLARE tables text; BEGIN
	SELECT string_agg(format('%I.%I', schemaname, tablename), ', ') INTO tables
	FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'payload_migrations';
	IF tables IS NOT NULL THEN EXECUTE 'TRUNCATE ' || tables || ' RESTART IDENTITY CASCADE'; END IF;
END $$`

test('the seed runs again after a wipe', async () => {
	await seed(payload)
	await database.exec(WIPE)
	await seed(payload) // Payload is still running, on an empty database
	expect((await payload.count({ collection: 'videos' })).totalDocs).toBe(3)
})
```

To start over with a new database instead (to test a fresh schema push, say), destroy Payload, close the database, and boot both again with a new `getPayload` key: the new database gets its schema.

## Transactions in tests

Payload runs each Local API operation in a transaction. To drive one yourself (to test a rollback, or to group writes):

```ts
const transactionID = await payload.db.beginTransaction()
const req = { transactionID }
await payload.create({ collection: 'comments', data: { body: 'draft' }, req })
await payload.db.rollbackTransaction(transactionID)
```

The partial `req` works on Payload 3 and 4 (Payload 4 no longer exports `createLocalReq`).

While a transaction is open it holds the only connection: every call until the commit or rollback must pass that `req`, or it waits for the connection and fails with `PGliteConnectionWaitError`.

## Access control in Payload 4

Payload 4's Local API enforces access control by default (Payload 3 bypassed it). Seed data with `overrideAccess: true`, and test access rules with `overrideAccess: false` and a `user`. The [Vercel example](../examples/vercel-plugin) does both.

## Many test files in parallel

Each file boots its own PGlite and pushes the whole schema into it. Alone, that takes a second or two; with a dozen files starting at once on a few cores (`turbo run test` across packages, a CI runner), the same `beforeAll` can take ten times as long and pass Vitest's 10 s default. Raise the hook timeout rather than chasing the number:

```ts
// vitest.config.ts
export default defineConfig({
	test: {
		hookTimeout: 120_000, // the beforeAll that starts PGlite and Payload
		testTimeout: 60_000,
	},
})
```

If boot times still grow with the number of files, cap the workers so they don't outnumber the cores, for example `maxWorkers: 4` (Vitest's `--maxWorkers`), or split slow suites into their own Vitest project.

## CI

Nothing to set up: PGlite runs inside the test process, so CI needs no database service, container or credentials. Use the timeouts above; slow runners need them most.

## Jest, node:test and others

`startPGlite` is plain async Node.js: use it in `beforeAll`/`afterAll` with any runner. Payload itself is ESM-only, so follow Payload's own guidance for running it under your runner.

## The development database in tests

Tests can also reuse the database the `payload-pglite` command provides (run `payload-pglite vitest`), which suits end-to-end tests against a dev server. With the dev server already running, `payload-pglite vitest` joins its database instead of failing. Unit and integration tests are better off with their own in-memory databases: they can run in parallel and start clean.
