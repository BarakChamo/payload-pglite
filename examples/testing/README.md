# Testing with an in-memory database per file

How to test Payload code on a real Postgres engine with Vitest. Each test file starts its own in-memory PGlite and boots Payload on it, through the same `postgresAdapter` production uses.

| File                                         | What it shows                                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [`src/test-payload.ts`](src/test-payload.ts) | The helper to copy: start a database, boot Payload, stop both in the right order                 |
| [`src/collections.ts`](src/collections.ts)   | Comments with a moderation hook that writes a log entry in the same transaction                  |
| [`testing.test.ts`](testing.test.ts)         | Tests of the hook, a real rollback, a seed run again after a wipe, and a hook that forgets `req` |

## The helper

`startTestPayload({ collections, connectionTimeoutMs })` returns `{ payload, database, reset, stop }`:

- `startPGlite()` with no directory: in memory, gone on `stop()`.
- A unique `getPayload` key, so every file gets its own instance.
- `reset()` truncates every table through `database.exec`, so a test can wipe and re-seed without restarting Payload.
- `database.query(sql, params)` reads the tables directly, alongside the running Payload.
- `stop()` destroys Payload first, which hands the connection back, then closes the database.

```ts
let app: TestPayload

beforeAll(async () => {
	app = await startTestPayload({ collections: () => [Comments, ModerationLog] })
})
afterAll(async () => {
	await app.stop()
})
```

## What the tests prove

- **The hook works on Postgres.** A clean comment is visible; a comment with a blocked word is flagged and the reason logged.
- **Rollbacks are real.** A transaction opened with `payload.db.beginTransaction()` and rolled back leaves nothing behind.
- **A seed survives a wipe.** An idempotent seed runs twice without duplicating, and seeds again after `reset()` empties the database.
- **A forgotten `req` fails fast.** A hook whose nested call doesn't pass `req` fails within `connectionTimeoutMs` (1 s here) with `PGliteConnectionWaitError`, whose message says to pass `req`. On a production pool the same hook would pass its tests and run outside the transaction.

See [Testing](../../docs/testing.md) for the details.
