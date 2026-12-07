<div align="center">
  <h1>payload-pglite</h1>
  <p><strong>Real PostgreSQL for Payload CMS development, tests and CI, with nothing to install.</strong></p>
  <p>Run your app on an embedded Postgres (PGlite) through the same Postgres adapter you deploy with,<br>and leave production untouched.</p>

<a href="https://github.com/BarakChamo/payload-pglite/actions/workflows/ci.yml"><img src="https://github.com/BarakChamo/payload-pglite/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
<a href="https://www.npmjs.com/package/payload-pglite"><img src="https://img.shields.io/npm/v/payload-pglite.svg" alt="npm" /></a>
<img src="https://img.shields.io/badge/Payload-3%20%7C%204-black" alt="Payload 3 and 4" />
<a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license" /></a>

  <p>
    <a href="#quick-start">Quick start</a> •
    <a href="docs/README.md">Docs</a> •
    <a href="#examples">Examples</a> •
    <a href="docs/testing.md">Testing</a> •
    <a href="CHANGELOG.md">Changelog</a> •
    <a href="https://www.npmjs.com/package/payload-pglite">npm</a>
  </p>
</div>

```bash
npx payload-pglite next dev
# PGlite starts in .cache/pglite, Next.js gets PAYLOAD_PGLITE_URL, and Payload runs on Postgres
```

```ts
// payload.config.ts: your deployed config, plus one wrapper
db: withPGlite(postgresAdapter({ pool: { connectionString: process.env.DATABASE_URL } }), {
	url: process.env.PAYLOAD_PGLITE_URL, // set in development only
}),
```

## Why payload-pglite

Payload on Postgres usually means running a database server for development: Docker, a local install, or a shared cloud database. SQLite avoids the server, but it is a different database, with a different adapter, different SQL and different behavior around transactions and locks. payload-pglite gives every checkout its own real Postgres, with no server.

|                                            | payload-pglite | Docker or local Postgres | Shared cloud database |    SQLite adapter     |
| ------------------------------------------ | :------------: | :----------------------: | :-------------------: | :-------------------: |
| Nothing to install, start or sign up for   |       ✅       |            ❌            |          ❌           |          ✅           |
| Same adapter and SQL as production         |       ✅       |            ✅            |          ✅           |          ❌           |
| Its own database per checkout and worktree |       ✅       |        with setup        |          ❌           |          ✅           |
| An in-memory database per test file        |       ✅       |            ❌            |          ❌           |          ✅           |
| CI without a database service              |       ✅       |            ❌            |          ❌           |          ✅           |
| Production config and bundle untouched     |       ✅       |            ✅            |          ✅           | ❌ (a second adapter) |

### What makes it different

- **Your production adapter, unchanged.** `@payloadcms/db-postgres` or `@payloadcms/db-vercel-postgres` runs the same SQL, migrations and Drizzle schema it runs in production. One wrapper points it at PGlite in development, and does nothing anywhere else.
- **Nothing reaches production.** Without a PGlite URL the wrapper returns your adapter itself. The entry your config imports contains no PGlite code, so your deployment's bundle and runtime are exactly what they were.
- **Nothing to install or run.** PGlite is Postgres compiled to WebAssembly, running inside the process. The `payload-pglite` command starts it, hands your dev server its URL, and shuts it down cleanly when your command exits.
- **One database per checkout.** Data lives in `.cache/pglite`, on a port the OS picks, behind a lock. Git worktrees, branches with different schemas and parallel projects never collide.
- **Seed and migrate while the dev server runs.** A second `payload-pglite` (a seed script, `payload migrate`, `psql`) joins the running dev server's database instead of failing. Clients take turns, one transaction at a time.
- **One script for local and deployed.** `"seed": "payload-pglite tsx seed.ts"` uses PGlite on your machine; with `PAYLOAD_PGLITE=off` set on staging, the same script runs untouched against the real database.
- **Tests on real Postgres.** `startPGlite()` gives each test file its own in-memory database, and `database.query` / `database.exec` inspect or wipe it while Payload keeps running. A fresh database always gets its schema, so tests can start over as often as they like.
- **Mistakes surface instead of hiding.** A nested Local API call that forgets `req` deadlocks against its own transaction. A production pool hides that until load; here it fails at once, with `PGliteConnectionWaitError` saying how to fix it.

## Quick start

### 1. Install

```bash
npm install payload-pglite
npm install --save-dev @electric-sql/pglite @electric-sql/pglite-socket
```

The two PGlite packages are only needed by the `payload-pglite` command and by tests, so they stay in `devDependencies`.

### 2. Wrap your Postgres adapter

```ts
import { postgresAdapter } from '@payloadcms/db-postgres'
import { buildConfig } from 'payload'
import { withPGlite } from 'payload-pglite'

export default buildConfig({
	db: withPGlite(postgresAdapter({ pool: { connectionString: process.env.DATABASE_URL } }), {
		url: process.env.PAYLOAD_PGLITE_URL,
	}),
	// ...
})
```

Prefer plugins? `plugins: [pglitePlugin({ url: process.env.PAYLOAD_PGLITE_URL })]` does the same. Both work with `vercelPostgresAdapter()` too.

### 3. Run your dev server through `payload-pglite`

```json
{
	"scripts": {
		"dev": "payload-pglite next dev",
		"payload": "payload-pglite payload",
		"seed": "payload-pglite tsx scripts/seed.ts"
	}
}
```

`npm run dev` now runs Payload on Postgres. `npm run payload migrate:create` and every other Payload CLI command use the same database. Deployments don't use the command, never get `PAYLOAD_PGLITE_URL`, and run your adapter as shipped.

## Examples

### Seed while the dev server runs

```bash
npm run dev           # terminal 1: payload-pglite next dev
npm run seed          # terminal 2: joins the dev server's database
# payload-pglite: using the database already open in process 4123 (payload-pglite next dev).
npm run payload migrate:status
```

No need to stop the dev server: the second command finds the running database through `.cache/pglite/.payload-pglite.json` and runs on it. A seed's transaction pauses the dev server's queries until it commits, so keep seed transactions short.

### One seed script for local and staging

```json
{ "scripts": { "seed": "payload-pglite tsx scripts/seed.ts" } }
```

```bash
npm run seed                                   # locally: PGlite in .cache/pglite
PAYLOAD_PGLITE=off npm run seed                # staging: untouched, with staging's DATABASE_URL
```

Set `PAYLOAD_PGLITE=off` once in the deployed environment's variables. Without it, `NODE_ENV=production` is refused, so a forgotten setting fails loudly instead of seeding a throwaway database.

### Monorepos and Turborepo

```json
{ "scripts": { "dev": "payload-pglite --cwd apps/admin turbo run dev" } }
```

Every process the command starts inherits the URL. App scripts that start with `payload-pglite` themselves run on the outer database instead of starting another. Pass `PAYLOAD_PGLITE_URL` through to tasks (Turborepo: `globalPassThroughEnv`).

### Git worktrees, side by side

```bash
git worktree add ../feature-x feature-x
cd ../feature-x && npm run dev -- --port 3001   # its own .cache/pglite, its own port
```

Each worktree keeps its own database, so a branch with a different schema never touches another branch's data.

### Inspect the database

```bash
npx payload-pglite sh -c 'psql "$DATABASE_URL"'    # joins the running dev server's database
```

Any Postgres client works alongside the dev server (`psql` itself must be installed).

### A test file on its own database

```ts
// test/payload.ts
import { postgresAdapter } from '@payloadcms/db-postgres'
import { buildConfig, getPayload } from 'payload'
import { withPGlite } from 'payload-pglite'
import { startPGlite } from 'payload-pglite/server'

import { collections } from '../src/collections'

export async function startTestPayload() {
	const database = await startPGlite() // in memory, gone on close
	const config = await buildConfig({
		collections: collections(),
		db: withPGlite(postgresAdapter({ pool: {} }), { url: database.url, connectionTimeoutMs: 5000 }),
		secret: 'test-secret',
	})
	const payload = await getPayload({ key: crypto.randomUUID(), config })
	return {
		payload,
		database,
		stop: async () => {
			await payload.destroy()
			await database.close()
		},
	}
}
```

```ts
// src/videos.test.ts
let app: Awaited<ReturnType<typeof startTestPayload>>
beforeAll(async () => {
	app = await startTestPayload()
})
afterAll(async () => {
	await app.stop()
})

test('the seed is idempotent and survives a wipe', async () => {
	await seedVideos(app.payload)
	await seedVideos(app.payload)
	expect((await app.payload.count({ collection: 'videos' })).totalDocs).toBe(3)

	await app.database.exec('TRUNCATE videos, series RESTART IDENTITY CASCADE') // Payload keeps running
	await seedVideos(app.payload)
	const { rows } = await app.database.query('SELECT count(*)::int AS count FROM videos')
	expect(rows).toStrictEqual([{ count: 3 }])
})
```

Test files run in parallel, each on its own database. Give Vitest a `hookTimeout` of a minute or two when many files boot Payload at once. → [Testing](docs/testing.md)

### Transactions that roll back for real

```ts
const transactionID = await payload.db.beginTransaction()
await payload.create({ collection: 'orders', data: order, req: { transactionID } })
await payload.db.rollbackTransaction(transactionID)
// nothing was written: the same rollback production's Postgres performs
```

### CI with no database service

```yaml
# .github/workflows/test.yml
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npm ci
      - run: npm test # PGlite runs inside the test process: no services, containers or secrets
```

### Migrations against the engine production runs

`push: true` (the default in development) keeps the schema in step as you edit. When you write migrations, generate and run them against PGlite, the same engine and SQL as production:

```bash
npx payload-pglite payload migrate:create add-summary
npx payload-pglite payload migrate
```

→ [Migrations](docs/migrations.md)

### Complete example apps

Each has its own README and tests that run in CI on Payload 3 and 4:

- [**Shop**](examples/shop): an existing app with `withPGlite`. Orders take stock in the same transaction, a refused order changes nothing, and concurrent orders never oversell.
- [**Vercel Postgres with the plugin**](examples/vercel-plugin): a docs site on `vercelPostgresAdapter` with `pglitePlugin`. Editors sign in, drafts stay private, and published pages are public.
- [**Testing**](examples/testing): one in-memory database per Vitest file, real rollbacks, a seed re-run after a wipe, and how a forgotten `req` fails fast.
- [**Migrations**](examples/migrations): generate, apply and evolve migrations through the Payload CLI under `payload-pglite`, with `push: false`.

## How it works

The `payload-pglite` command starts PGlite behind a loopback Postgres socket (`127.0.0.1`, a port the OS picks), then runs your command with `PAYLOAD_PGLITE_URL` and `DATABASE_URL` set to it. When it sees that URL, `withPGlite` points your adapter at it and fits it to PGlite:

- **One session, taken in turns.** PGlite runs one transaction at a time. Any number of clients can connect, and they take turns; Payload's pool is capped at one connection, and read replicas are switched off.
- **A fresh schema for every new database.** The first connect to each database pushes the schema, even when the same process already pushed it to another.
- **Clean reconnects.** On hot reload and on shutdown the old pool is drained, so the next one can connect straight away.
- **Explained waits.** A call that waits longer than 30 s for the connection fails with `PGliteConnectionWaitError`, which names the usual cause.

→ [How it works](docs/how-it-works.md)

## The `payload-pglite` command

```text
payload-pglite [--cwd <directory>] <command> [arguments...]
```

It runs any command: `next dev`, `payload migrate`, a seed script, `turbo dev`. It keeps the data in `PAYLOAD_PGLITE_DATA_DIR` (default `.cache/pglite`), forwards signals, and exits with your command's exit code.

| Situation                                    | What the command does                                   |
| -------------------------------------------- | ------------------------------------------------------- |
| Nothing running                              | Starts the database, runs your command, closes it after |
| The dev server already has the database open | Joins it, and says which process it joined              |
| Inside another `payload-pglite`              | Runs on the outer one's database                        |
| `PAYLOAD_PGLITE=off`                         | Runs your command untouched, without PGlite             |
| `NODE_ENV=production`                        | Refuses, unless `PAYLOAD_PGLITE=off`                    |

→ [Development](docs/development.md)

## API at a glance

| Export                         | From                    | For                                                                |
| ------------------------------ | ----------------------- | ------------------------------------------------------------------ |
| `withPGlite(adapter, { url })` | `payload-pglite`        | Wrapping your Postgres adapter; a no-op without `url`              |
| `pglitePlugin({ url })`        | `payload-pglite`        | The same, as a plugin                                              |
| `PGliteConnectionWaitError`    | `payload-pglite`        | The explained "waited for the connection" error                    |
| `startPGlite({ dataDir? })`    | `payload-pglite/server` | A database for tests and tools: `url`, `query`, `exec`, `close`    |
| `PGliteStartError`             | `payload-pglite/server` | Start failures; `DATABASE_BUSY` names the process holding the data |

→ [API reference](docs/api.md)

## Compatibility

|          |                                                                                                                                                         |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Payload  | 3 (≥ 3.94) and 4 (beta)                                                                                                                                 |
| Adapters | `@payloadcms/db-postgres`, `@payloadcms/db-vercel-postgres` (without `forceUseVercelPostgres`)                                                          |
| PGlite   | `@electric-sql/pglite` 0.5, `@electric-sql/pglite-socket` 0.2                                                                                           |
| Node     | 22, 24, 26+ (as Payload requires)                                                                                                                       |
| Use      | Development, tests and CI. Never production.                                                                                                            |
| Limits   | One transaction at a time; `COPY … FROM STDIN` refused; LISTEN/NOTIFY within one client only ([details](docs/how-it-works.md#one-session-many-clients)) |

CI runs every suite on Payload 3 and 4. payload-pglite is pre-1.0, so minor versions may still change the API; the [changelog](CHANGELOG.md) lists every change.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, and [TESTING.md](TESTING.md) for the suites.

## License

[MIT](LICENSE)
