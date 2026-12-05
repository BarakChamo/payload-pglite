# Testing with an in-memory database per file

How to test Payload code on a real Postgres engine with Vitest. Each test file starts its own in-memory PGlite and boots Payload on it, through the same `postgresAdapter` production uses.

| File                                         | What it shows                                                                    |
| -------------------------------------------- | -------------------------------------------------------------------------------- |
| [`src/test-payload.ts`](src/test-payload.ts) | The helper to copy: start a database, boot Payload, stop both in the right order |
| [`src/collections.ts`](src/collections.ts)   | Comments with a moderation hook that writes a log entry in the same transaction  |
| [`testing.test.ts`](testing.test.ts)         | Tests of the hook, a real rollback, and a hook that forgets `req`                |

## The helper

`startTestPayload({ collections, connectionTimeoutMs })` returns `{ payload, stop }`:

- `startPGlite()` with no directory: in memory, gone on `stop()`.
- A unique `getPayload` key, so every file gets its own instance.
- `PAYLOAD_FORCE_DRIZZLE_PUSH=true`, because each database starts empty and Payload would otherwise skip a schema push it has already done in this process.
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
- **A forgotten `req` fails fast.** A hook whose nested call doesn't pass `req` fails within `connectionTimeoutMs` (1 s here) with `PGliteConnectionWaitError`, whose message says to pass `req`. On a production pool the same hook would pass its tests and run outside the transaction.

See [Testing](../../docs/testing.md) for the details.
