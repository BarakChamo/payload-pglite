# Adapters

payload-pglite doesn't replace your database adapter. It fits Payload's own Postgres adapter to PGlite when, and only when, you give it a PGlite URL. The config you deploy is the config you develop with.

## Supported adapters

| Adapter                                                    | Supported | Notes                                                                                 |
| ---------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------- |
| `postgresAdapter` (`@payloadcms/db-postgres`)              | ✅        | node-postgres pool                                                                    |
| `vercelPostgresAdapter` (`@payloadcms/db-vercel-postgres`) | ✅        | Uses node-postgres for local URLs, which is what PGlite needs                         |
| `vercelPostgresAdapter({ forceUseVercelPostgres: true })`  | ❌        | Forces Neon's WebSocket driver, which PGlite can't serve; refused with an explanation |
| SQLite, MongoDB, other adapters                            | ❌        | Refused when a PGlite URL is set; passed through untouched without one                |

Payload 3.94 or later is required (3.94 added the transaction-aware document-lock lookup a single connection needs), and Payload 4 is supported. Older versions are refused when Payload starts.

## The wrapper: `withPGlite`

```ts
import { postgresAdapter } from '@payloadcms/db-postgres'
import { withPGlite } from 'payload-pglite'

export default buildConfig({
	db: withPGlite(postgresAdapter({ pool: { connectionString: process.env.DATABASE_URL } }), {
		url: process.env.PAYLOAD_PGLITE_URL,
	}),
})
```

`withPGlite(adapter, options)` returns:

- **without `url`:** `adapter` itself, the very same object. Payload runs your adapter as shipped.
- **with `url`:** a copy of `adapter` whose `init` fits the initialised adapter to PGlite (see [What changes](#what-changes)).

## The plugin: `pglitePlugin`

```ts
import { vercelPostgresAdapter } from '@payloadcms/db-vercel-postgres'
import { pglitePlugin } from 'payload-pglite'

export default buildConfig({
	db: vercelPostgresAdapter(),
	plugins: [pglitePlugin({ url: process.env.PAYLOAD_PGLITE_URL })],
})
```

The plugin applies `withPGlite` to `config.db` with the same options. Use whichever reads better in your config: the result is identical.

- It runs first (`order: -100`), so plugins that read or wrap `config.db` see the fitted adapter.
- Its slug is `PGLITE_PLUGIN_SLUG` (`'payload-pglite'`), for plugins that look each other up in `config.plugins`.
- Without `url` it returns the config unchanged.

## Options

Both take the same options.

| Option                | Default  | What it does                                                                                                                                                  |
| --------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url`                 | —        | The running PGlite's URL: `PAYLOAD_PGLITE_URL` from the `payload-pglite` command, or `url` from `startPGlite()`. Without it, nothing changes.                 |
| `connectionTimeoutMs` | `30_000` | How long a database call may wait for the single connection before failing with `PGliteConnectionWaitError`. Use a short value (1–5 s) in tests to fail fast. |

The URL must be a `postgres://` or `postgresql://` URL on `127.0.0.1`, `localhost` or `[::1]`. Anything else is refused with a `TypeError`, so a production URL can't be mistaken for PGlite; the message never repeats the URL, which may hold a password.

Read the URL through your app's own environment handling, the same way you read `DATABASE_URL`. A deployment never sets `PAYLOAD_PGLITE_URL`; if your environment schema is strict, declare it as optional and development-only.

## What changes

With a `url`, once Payload initialises the adapter:

| Setting                        | Becomes                        | Why                                                                                                          |
| ------------------------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `pool.connectionString`        | `url`                          | Your configured `DATABASE_URL` is ignored while PGlite runs, so development never touches a shared database. |
| `pool.max`                     | `1`                            | The socket serves one connection at a time.                                                                  |
| `pool.connectionTimeoutMillis` | `connectionTimeoutMs`          | So a stuck wait fails with an explanation instead of hanging.                                                |
| other `pool` options           | kept                           | `ssl`, `idleTimeoutMillis`, `application_name` and the rest pass through.                                    |
| `readReplicas`                 | off                            | Each replica opens another pool.                                                                             |
| `connect`                      | drains the previous pool first | Hot reload builds a new pool; the old one must hand the connection back first.                               |
| `destroy`                      | drains the pool                | So the next process, or the next test, can connect at once.                                                  |

Everything else (schema, `push`, migrations, `migrationDir`, `schemaName`, extensions, hooks, `idType`, transactions) is your adapter's own behavior.

## What is refused

| Situation                                    | When                                               | Error                                                                                       |
| -------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| A non-Postgres adapter with a `url`          | When called (the plugin: when the config is built) | `TypeError: withPGlite: expected a Payload Postgres adapter …`                              |
| A `url` that isn't a loopback Postgres URL   | When called                                        | `TypeError: … the PGlite URL must be a postgres:// URL on 127.0.0.1, localhost or [::1]`    |
| `connectionTimeoutMs` not a positive integer | When called                                        | `TypeError: … connectionTimeoutMs must be a positive integer.`                              |
| `forceUseVercelPostgres: true` with a `url`  | When Payload starts                                | `Error: withPGlite: forceUseVercelPostgres sends queries through Neon’s WebSocket driver …` |
| Payload before 3.94 with a `url`             | When Payload starts                                | `TypeError: withPGlite: this Payload version reads document locks outside …`                |

None of these can happen in a deployment, because a deployment has no `url`.

## Production

The root entry, `payload-pglite`, contains the wrapper, the plugin and the error class: a few kilobytes, no dependencies, and no PGlite code. A test proves that importing it loads neither PGlite, its socket server nor the directory lock. Without a `url` it returns your adapter or config unchanged, so there is no runtime cost.

The engine lives in `payload-pglite/server` and the `payload-pglite` command. Neither belongs in code a deployment runs; keep `@electric-sql/pglite` and `@electric-sql/pglite-socket` in `devDependencies`.
