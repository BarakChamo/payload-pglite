# Development

The `payload-pglite` command gives a development process its own Postgres: it starts PGlite (or joins the one already running for this checkout), runs your command with the database's URL, and shuts everything down when your command ends.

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

While the command runs, the directory is locked (a `.lock` folder beside it), and `.payload-pglite.json` inside it names the process and its URL. A second `payload-pglite` on the same directory never opens the files a second time: it joins the running database instead (see below). Two directories never interfere, which is what makes worktrees safe.

## Seeds and migrations while the dev server runs

Run them as usual; there's no need to stop the dev server:

```bash
npm run dev                                  # payload-pglite next dev, in one terminal
npx payload-pglite tsx scripts/seed.ts       # in another
npx payload-pglite payload migrate
```

The second command finds the dev server's database through `.payload-pglite.json`, prints `using the database already open in process <pid> (<command>)`, and runs on it. When it ends, the dev server's database keeps running.

Both processes are clients of one PGlite session, and they take turns: a client keeps the session from its first query until it is idle again (every query answered, no transaction open), and the other waits. A long seed transaction pauses the dev server's queries until it commits, and the other way round; `connectionTimeoutMs` doesn't cut that wait short, so keep seed transactions short. A seed that boots Payload pushes its schema like the dev server does, so run it from the same branch.

Seeds that load data with `COPY … FROM STDIN` (`pg-copy-streams`, a plain-text `pg_dump` with data) are refused with `COPY FROM STDIN is not supported`, because PGlite can't receive COPY data and would stop answering; use `INSERT` instead. A `LISTEN` in the dev server doesn't receive a seed's `NOTIFY`: clients share one session, and notifications don't cross between them.

## One script, local and deployed

A seed script or migration that runs both on your machine and against a deployed database can start with `payload-pglite` everywhere:

```json
{
	"scripts": {
		"seed": "payload-pglite tsx scripts/seed.ts"
	}
}
```

- **On a deployed environment** (staging, a deploy hook, CI with its own Postgres), set `PAYLOAD_PGLITE=off`. The command then runs your script untouched, with that environment's `DATABASE_URL`, and starts nothing. Set it once in the environment's variables.
- **Inside another `payload-pglite`**: when `PAYLOAD_PGLITE_URL` is already set, the inner command runs on that database instead of starting another. A root script such as `payload-pglite turbo run seed` can call app scripts that start with `payload-pglite` too.
- **Run directly**, without a wrapper around it, the script still gets PGlite, never a fallback database.

`NODE_ENV=production` without `PAYLOAD_PGLITE=off` is still refused, so a deployed environment that forgets the setting fails loudly instead of seeding a throwaway database.

The command doesn't decide from `DATABASE_URL`: tools such as `bun run` load `.env` into the environment, so a local `.env` pointing at a shared database would otherwise send local seeds there.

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

## One session

PGlite is a single-session engine. Any number of clients can connect, and they take turns on the session one transaction at a time; `withPGlite` holds Payload's own pool to one connection. Development serializes work that production would run in parallel. For a dev server this is not noticeable; for a load test, use a real Postgres.

The single connection has one benefit: it catches a real bug that a production pool hides. A nested Local API call inside a hook that doesn't pass `req` can't join the transaction that holds the connection, so it waits for itself. In production that call quietly takes another pooled connection and runs outside the transaction, where it can read data the transaction hasn't committed yet as missing, or wait on rows the transaction has locked; here it fails after `connectionTimeoutMs` with `PGliteConnectionWaitError`. Pass `req` to every Local API call inside a hook. See [Troubleshooting](troubleshooting.md#pgliteconnectionwaiterror).

## Production

The command refuses to run when `NODE_ENV=production`, before creating any file, unless `PAYLOAD_PGLITE=off` tells it to run your command without PGlite. PGlite is a single-session, single-process engine; it is not a production database. Deploy with Postgres and leave `PAYLOAD_PGLITE_URL` unset: your adapter then runs exactly as configured.

## Inspecting the database

While the command runs, any Postgres client can connect through `DATABASE_URL`, alongside the dev server. Run the client under its own command, which joins the running database:

```bash
payload-pglite sh -c 'psql "$DATABASE_URL"'
```

An open transaction in `psql` (`BEGIN` without `COMMIT`) holds the session, and the dev server waits for it. `\copy … to` works; `\copy … from` is refused with an error (PGlite can't receive COPY data). `SET` in `psql` changes the setting for the dev server too: there is one session.

The command runs your program directly, without a shell, so `$DATABASE_URL` must be expanded by a shell inside it, as above.

## Without the command

If you'd rather start the database yourself (in a custom dev script, a test harness, or a tool), use `startPGlite` from `payload-pglite/server`; see [Testing](testing.md) and the [API reference](api.md#startpglite).
