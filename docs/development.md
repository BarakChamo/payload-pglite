# Development

The `payload-pglite` command gives a development process its own Postgres: it starts PGlite, runs your command with the database's URL, and shuts everything down when your command ends.

```text
payload-pglite [--cwd <directory>] <command> [arguments...]
payload-pglite --help
```

## Running your app

```json
{
	"scripts": {
		"dev": "payload-pglite next dev",
		"payload": "payload-pglite payload",
		"seed": "payload-pglite tsx scripts/seed.ts"
	}
}
```

Any command works: a Next.js dev server, the Payload CLI, a seed script, a Turborepo pipeline, a shell. The command gets two environment variables, both set to the database's loopback URL:

- `PAYLOAD_PGLITE_URL`: what you pass to `withPGlite` or `pglitePlugin`. Only development sets it.
- `DATABASE_URL`: overridden too, for tools that read the conventional name directly (a seed script with its own `pg` client, a migration tool, `psql $DATABASE_URL`). Any `DATABASE_URL` in your `.env` is ignored while the command runs.

Everything else in the environment passes through unchanged.

## The data directory

The database lives in `.cache/pglite`, relative to the working directory, and survives restarts. Add `.cache/` to `.gitignore`.

| To                                | Do                                                                         |
| --------------------------------- | -------------------------------------------------------------------------- |
| Keep the data somewhere else      | `PAYLOAD_PGLITE_DATA_DIR=.data/db payload-pglite next dev`                 |
| Start from scratch                | Stop the dev server, delete the directory; `push` or `migrate` rebuilds it |
| Run the command in another folder | `payload-pglite --cwd apps/admin next dev` (relative to where you are)     |

`PAYLOAD_PGLITE_DATA_DIR` is resolved against `--cwd` (or the current directory). Absolute paths work too.

While the command runs, the directory is locked (a `.lock` folder beside it). A second `payload-pglite` on the same directory fails at once with `DATABASE_BUSY` instead of corrupting the data. Two directories never interfere, which is what makes worktrees safe.

## Ports and worktrees

The socket binds `127.0.0.1` on a port the operating system picks, so nothing is configured and nothing collides:

- Two projects, two worktrees of one project, or a dev server next to a test run each get their own database and port.
- Each git worktree keeps its own `.cache/pglite`, so branches with different schemas never share a database. Removing the worktree removes its data.
- The URL changes on every start. Read it from `PAYLOAD_PGLITE_URL`; don't copy it into `.env`.

## Monorepos

Start the command where the database belongs, and let it run the rest:

```json
{
	"scripts": {
		"dev": "payload-pglite --cwd apps/admin turbo run dev"
	}
}
```

Every process the command starts inherits the URL, so a Turborepo or Nx pipeline, a Vercel `vercel dev` or a `concurrently` group all reach the same database. Only the process that runs Payload needs to pass it to `withPGlite`; other services reach Payload over HTTP as they do in production. Make sure your task runner passes `PAYLOAD_PGLITE_URL` through to tasks (Turborepo: list it in `globalPassThroughEnv` or the task's `passThroughEnv`).

## Signals and exit codes

- `Ctrl+C` (SIGINT), SIGTERM and SIGHUP are forwarded to your command. If it hasn't exited ten seconds later, it is killed.
- The database closes only after your command exits: data is flushed, the socket closes and the lock is released.
- The command exits with your command's exit code (128 + the signal number if a signal ended it). It exits with 127 if your command can't be started, and 1 if the database can't.

## One connection

PGlite serves one connection, and `withPGlite` holds Payload's pool to one. Every query takes its turn, so development serializes work that production would run in parallel. For a dev server this is not noticeable; for a load test, use a real Postgres.

The single connection has one benefit: it catches a real bug that a production pool hides. A nested Local API call inside a hook that doesn't pass `req` can't join the transaction that holds the connection, so it waits for itself. In production that call quietly takes another pooled connection and runs outside the transaction, where it can read data the transaction hasn't committed yet as missing, or wait on rows the transaction has locked; here it fails after `connectionTimeoutMs` with `PGliteConnectionWaitError`. Pass `req` to every Local API call inside a hook. See [Troubleshooting](troubleshooting.md#pgliteconnectionwaiterror).

## Production

The command refuses to run when `NODE_ENV=production`, before creating any file. PGlite is a single-connection, single-process engine; it is not a production database. Deploy with Postgres and leave `PAYLOAD_PGLITE_URL` unset: your adapter then runs exactly as configured.

## Inspecting the database

While the command runs, any Postgres client can connect through `DATABASE_URL`. One connection at a time, so stop the dev server's queries first, or run the client under its own command:

```bash
payload-pglite sh -c 'psql "$DATABASE_URL"'
```

The command runs your program directly, without a shell, so `$DATABASE_URL` must be expanded by a shell inside it, as above.

## Without the command

If you'd rather start the database yourself (in a custom dev script, a test harness, or a tool), use `startPGlite` from `payload-pglite/server`; see [Testing](testing.md) and the [API reference](api.md#startpglite).
