# API reference

| Entry                   | Exports                                                                                                                              | Loads PGlite |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------ |
| `payload-pglite`        | `withPGlite`, `pglitePlugin`, `PGLITE_PLUGIN_SLUG`, `PGliteConnectionWaitError`, `PGliteOptions`                                     | No           |
| `payload-pglite/server` | `startPGlite`, `PGliteStartError`, `StartPGliteOptions`, `RunningPGlite`, `PGliteQueryResult`, `PGliteOwner`, `PGliteStartErrorCode` | When started |
| `payload-pglite` (bin)  | The command                                                                                                                          | Yes          |

## `withPGlite`

```ts
function withPGlite<Adapter extends DatabaseAdapterObj>(
	adapter: Adapter,
	options?: PGliteOptions,
): Adapter
```

Fits a Payload Postgres adapter to PGlite when `options.url` is set; returns `adapter` itself otherwise. See [Adapters](adapters.md).

Throws `TypeError` for invalid options, or for a non-Postgres adapter with a `url`. When Payload initialises the adapter, throws for `forceUseVercelPostgres: true` and Payload before 3.94.

## `pglitePlugin`

```ts
function pglitePlugin(options?: PGliteOptions): Plugin
```

A Payload plugin that applies `withPGlite` to `config.db`. Carries `slug: PGLITE_PLUGIN_SLUG`, `order: -100` and `options`. Throws `TypeError` for invalid options when called.

## `PGLITE_PLUGIN_SLUG`

```ts
const PGLITE_PLUGIN_SLUG = 'payload-pglite'
```

## `PGliteOptions`

```ts
type PGliteOptions = {
	/** @description The running PGlite's URL. Without it, nothing changes. */
	url?: string | undefined
	/** @description Milliseconds a call may wait for the single connection. Default 30 000. */
	connectionTimeoutMs?: number | undefined
}
```

`url` must be a `postgres://` or `postgresql://` URL on `127.0.0.1`, `localhost` or `[::1]`. `connectionTimeoutMs` must be a positive integer.

## `PGliteConnectionWaitError`

```ts
class PGliteConnectionWaitError extends Error {
	readonly name: 'PGliteConnectionWaitError'
	readonly timeoutMs: number
	readonly cause: Error // node-postgres's "timeout exceeded when trying to connect"
}
```

Thrown to a database call that waited longer than `connectionTimeoutMs` for the connection. Payload may wrap it; check the error's `cause` chain. See [Troubleshooting](troubleshooting.md#pgliteconnectionwaiterror).

## `startPGlite`

```ts
function startPGlite(options?: StartPGliteOptions): Promise<RunningPGlite>

type StartPGliteOptions = {
	/**
	 * @description Persistent data directory, created if missing and locked while open. Omit for
	 * in-memory.
	 */
	dataDir?: string | undefined
}

type RunningPGlite = {
	/**
	 * @description A loopback URL:
	 * `postgresql://postgres:postgres@127.0.0.1:<port>/postgres?sslmode=disable&application_name=…`.
	 * Any number of clients can connect; they take turns on the one session.
	 */
	readonly url: string
	/** @description Runs one statement, with $1-style parameters, in-process. */
	readonly query: <Row = Record<string, unknown>>(
		sql: string,
		params?: readonly unknown[],
	) => Promise<PGliteQueryResult<Row>>
	/** @description Runs one or more statements without parameters, in-process. */
	readonly exec: (sql: string) => Promise<void>
	/**
	 * @description Stops the socket, flushes the data and releases the lock. Safe to call more than
	 * once.
	 */
	readonly close: () => Promise<void>
}
```

```ts
type PGliteQueryResult<Row> = {
	readonly rows: Row[]
	readonly affectedRows?: number | undefined // for INSERT, UPDATE and DELETE
}
```

Starts PGlite behind a loopback socket on a port the operating system picks. Clients take turns on PGlite's single session: one holds it from its first query until it is idle again (every query answered, no transaction open), and the next waits. With a `dataDir`, it writes `<dataDir>/.payload-pglite.json` (see `PGliteOwner`) and removes it on `close`. It installs no process signal handlers and reads no environment variables; close it yourself, after the clients that use it.

`query` and `exec` run SQL inside the process, with no connection, in turn with the connected clients. Use them in tests to inspect, wipe or prepare tables between Payload calls. Both throw if a transaction is open when they are called (they would wait for it, and in a test that transaction is usually the caller's own). A transaction must begin and end within one `exec` call; one left open is rolled back and the call throws. Both refuse `COPY … FROM STDIN` before running anything (PGlite would block the process); connected clients get the same refusal as an ordinary error. See [How it works](how-it-works.md#copy-from-stdin-is-refused).

Throws `PGliteStartError`.

## `PGliteStartError`

```ts
class PGliteStartError extends Error {
	readonly name: 'PGliteStartError'
	readonly code: 'INVALID_DIRECTORY' | 'DATABASE_BUSY' | 'DATABASE_UNAVAILABLE'
	readonly owner: PGliteOwner | undefined // with DATABASE_BUSY: the running holder, if recorded
	readonly cause?: unknown // the underlying failure, when there is one
}

type PGliteOwner = {
	readonly pid: number
	readonly command: string // such as "payload-pglite next dev"
	readonly startedAt: string // ISO 8601
	readonly url: string // reaches the running database from this machine
}
```

| Code                   | Meaning                                                                                        |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| `INVALID_DIRECTORY`    | `dataDir` is empty or blank                                                                    |
| `DATABASE_BUSY`        | Another process holds the directory's lock; `owner` names it, and its `url` joins its database |
| `DATABASE_UNAVAILABLE` | The engine, socket or directory failed; see `cause`                                            |

Messages are safe to show to a developer; they contain no paths, URLs or driver output. A `DATABASE_BUSY` message names the holding process and its command.

## The `payload-pglite` command

```text
payload-pglite [--cwd <directory>] <command> [arguments...]
payload-pglite --help | -h
```

| Argument      | Meaning                                                                               |
| ------------- | ------------------------------------------------------------------------------------- |
| `--cwd <dir>` | Run the command in `<dir>` (resolved against the current directory). Must come first. |
| `<command>`   | The program to run, found on `PATH`. Run directly, without a shell.                   |
| `[arguments]` | Passed to the command untouched, including flags that look like this command's own.   |

| Environment variable      | Read by the command | Set for your command | Meaning                                                                                                                                           |
| ------------------------- | ------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PAYLOAD_PGLITE`          | ✅                  | passed through       | `off` runs your command untouched, without PGlite, even in production.                                                                            |
| `PAYLOAD_PGLITE_DATA_DIR` | ✅                  | passed through       | Data directory, relative to `--cwd`. Default `.cache/pglite`.                                                                                     |
| `NODE_ENV`                | ✅                  | passed through       | `production` makes the command refuse to run, unless `PAYLOAD_PGLITE=off`.                                                                        |
| `PAYLOAD_PGLITE_URL`      | ✅                  | ✅                   | The database's URL. Pass it to `withPGlite` or `pglitePlugin`. Already set (inside another `payload-pglite`): your command runs on that database. |
| `DATABASE_URL`            |                     | ✅ (overridden)      | The same URL, for tools that read the conventional name.                                                                                          |

| Exit code      | When                                                             |
| -------------- | ---------------------------------------------------------------- |
| your command's | Your command exited normally                                     |
| 128 + n        | Your command was ended by signal n                               |
| 127            | Your command couldn't be started (not found, not executable)     |
| 1              | Usage error, production, or the database couldn't start or close |
| 0              | `--help`                                                         |

Which database your command gets, in order:

1. `PAYLOAD_PGLITE=off`: none; your command runs with the environment as it is.
2. `NODE_ENV=production`: refused.
3. `PAYLOAD_PGLITE_URL` already set: that one.
4. The data directory already open in a running `payload-pglite` or `startPGlite`: that one, found through `<dataDir>/.payload-pglite.json`. The command prints which process it joined. If that process is still starting and hasn't written the file yet, the command waits for it, up to 30 seconds.
5. Otherwise: a new one in the data directory, closed after your command exits.

SIGINT, SIGTERM and SIGHUP are forwarded to your command; ten seconds later, a command that hasn't exited is killed. A database the command started closes after your command exits.
