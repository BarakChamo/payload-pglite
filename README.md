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

Payload on Postgres usually means running a database server for development: Docker, a local install, or a shared cloud branch. SQLite avoids that, but it is a different database, with a different adapter, different SQL and different behavior around transactions and locks. payload-pglite gives every checkout its own real Postgres, with no server:

- **Your production adapter, unchanged.** `@payloadcms/db-postgres` or `@payloadcms/db-vercel-postgres` runs the same SQL, migrations and Drizzle schema it runs in production. You are not swapping in a different adapter for development.
- **Nothing reaches production.** Without a PGlite URL the wrapper returns your adapter untouched. The entry your config imports has no PGlite code in it, so your deployment's bundle and runtime are exactly what they were.
- **Nothing to install or run.** PGlite is Postgres compiled to WebAssembly, in-process. The `payload-pglite` command starts it, hands your dev server its URL, and shuts it down cleanly.
- **One database per checkout.** Data lives in `.cache/pglite`, on a port the OS picks, behind a lock: git worktrees and parallel projects never collide.
- **Seed while you develop.** `payload-pglite tsx scripts/seed.ts` or `payload-pglite payload migrate` joins the running dev server's database. With `PAYLOAD_PGLITE=off`, the same script runs against staging untouched.
- **Tests on real Postgres.** `startPGlite()` gives each test file an in-memory database in under a second, with `query` and `exec` to inspect or wipe it while Payload runs.
- **Mistakes surface instead of hiding.** A nested Local API call that forgets `req` deadlocks against its own transaction. A production pool hides this until load; with PGlite, Payload's pool has one connection, so it fails at once, with an error that says how to fix it.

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

Prefer plugins? `plugins: [pglitePlugin({ url: process.env.PAYLOAD_PGLITE_URL })]` does the same. It works with `vercelPostgresAdapter()` too.

### 3. Run your dev server through `payload-pglite`

```json
{
	"scripts": {
		"dev": "payload-pglite next dev",
		"payload": "payload-pglite payload"
	}
}
```

`npm run dev` now runs Payload on Postgres. `npm run payload migrate:create` and every other Payload CLI command use the same database. Deployments don't use the command, never get `PAYLOAD_PGLITE_URL`, and run your adapter as shipped.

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

It runs any command: `next dev`, `payload migrate`, a seed script, `turbo dev`. It keeps the data in `PAYLOAD_PGLITE_DATA_DIR` (default `.cache/pglite`), forwards signals, exits with your command's exit code, and refuses `NODE_ENV=production`.

- **With the dev server running**, a second `payload-pglite` (a seed, a migration, `psql`) joins its database instead of failing.
- **Inside another `payload-pglite`**, it runs on the outer one's database.
- **With `PAYLOAD_PGLITE=off`**, it runs your command untouched, so one `"seed": "payload-pglite tsx seed.ts"` works locally and on staging.

→ [Development](docs/development.md)

## Tests

```ts
import { startPGlite } from 'payload-pglite/server'

const database = await startPGlite() // in memory; pass { dataDir } to keep it
const payload = await getPayload({
	config: await buildConfig({
		...config,
		db: withPGlite(postgresAdapter({ pool: {} }), { url: database.url }),
	}),
})
// ...
await database.exec('TRUNCATE posts RESTART IDENTITY CASCADE') // SQL while Payload runs
await payload.destroy()
await database.close()
```

→ [Testing](docs/testing.md)

## Migrations

`push: true` (the default in development) keeps the schema in step as you edit. When you write migrations, generate and run them against PGlite, the same engine and SQL as production:

```bash
npx payload-pglite payload migrate:create add-summary
npx payload-pglite payload migrate
```

→ [Migrations](docs/migrations.md)

## Examples

- [**Shop**](examples/shop): an existing app with `withPGlite`. Orders take stock in the same transaction, a refused order changes nothing, and concurrent orders never oversell.
- [**Vercel Postgres with the plugin**](examples/vercel-plugin): a docs site on `vercelPostgresAdapter` with `pglitePlugin`. Editors sign in, drafts stay private, and published pages are public.
- [**Testing**](examples/testing): one in-memory database per Vitest file, real rollbacks, a seed re-run after a wipe, and how a forgotten `req` fails fast.
- [**Migrations**](examples/migrations): generate, apply and evolve migrations through the Payload CLI under `payload-pglite`, with `push: false`.

Each example has its own README and tests that run in CI.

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
