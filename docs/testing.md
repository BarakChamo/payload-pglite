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
	process.env.PAYLOAD_FORCE_DRIZZLE_PUSH = 'true' // see "Schema push" below
	const database = await startPGlite()
	const config = await buildConfig({
		collections: collections(),
		db: withPGlite(postgresAdapter({ pool: {} }), { url: database.url, connectionTimeoutMs: 5000 }),
		secret: 'test-secret',
	})
	const payload = await getPayload({ key: crypto.randomUUID(), config })
	return {
		payload,
		stop: async () => {
			await payload.destroy() // first: hands the connection back
			await database.close()
		},
	}
}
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

The [testing example](../examples/testing) is a complete version, with a moderation hook, a rollback and the forgotten-`req` case.

Things to get right:

- **A unique `key` for `getPayload`.** Payload caches one instance per key; without one, a second file in the same worker would get the first file's Payload.
- **Destroy Payload before closing the database.** `destroy` drains the pool; closing the database first leaves the pool talking to nothing.
- **A fresh `collections` array per config.** `buildConfig` adds Payload's own collections to the array you give it, so share a function that builds the array, not the array.
- **A short `connectionTimeoutMs`** (1–5 s), so a hook that forgets `req` fails the test quickly with `PGliteConnectionWaitError` instead of at the 30 s default.

## Schema push

Payload's Postgres adapters remember the last schema they pushed, for the whole process, and skip a push that matches it. A test runner that boots a second Payload with the same collections in the same process (two `describe` blocks with their own databases, or a runner without per-file isolation) would get a fresh, empty database and no tables.

Set `PAYLOAD_FORCE_DRIZZLE_PUSH=true` in tests: every PGlite database starts empty, so it always needs the push. Set it in the helper (as above) or in the runner's environment:

```ts
// vitest.config.ts
export default defineConfig({ test: { env: { PAYLOAD_FORCE_DRIZZLE_PUSH: 'true' } } })
```

If your tests run migrations instead (`push: false` and `payload.db.migrate()`), this doesn't apply.

## In memory or on disk

| `startPGlite(...)`         | Use it for                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| `startPGlite()`            | Tests: in memory, nothing to clean up, gone on `close()`                                    |
| `startPGlite({ dataDir })` | Tools and suites that reopen a database: persistent, locked to one process while it is open |

Keep each database to one test file at a time: one connection means one Payload. Test files can run in parallel, each with its own database.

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

## CI

Nothing to set up: PGlite runs inside the test process, so CI needs no database service, container or credentials. Allow time for Payload to boot on a slow runner:

```ts
// vitest.config.ts
export default defineConfig({ test: { hookTimeout: 120_000, testTimeout: 60_000 } })
```

## Jest, node:test and others

`startPGlite` is plain async Node.js: use it in `beforeAll`/`afterAll` with any runner. Payload itself is ESM-only, so follow Payload's own guidance for running it under your runner.

## The development database in tests

Tests can also reuse the database the `payload-pglite` command provides (run `payload-pglite vitest`), which suits end-to-end tests against a dev server. Unit and integration tests are better off with their own in-memory databases: they can run in parallel and start clean.
