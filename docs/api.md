# API reference

| Entry                   | Exports                                                                                          | Loads PGlite |
| ----------------------- | ------------------------------------------------------------------------------------------------ | ------------ |
| `payload-pglite`        | `withPGlite`, `pglitePlugin`, `PGLITE_PLUGIN_SLUG`, `PGliteConnectionWaitError`, `PGliteOptions` | No           |
| `payload-pglite/server` | `startPGlite`, `PGliteStartError`, `StartPGliteOptions`, `RunningPGlite`, `PGliteStartErrorCode` | When started |
| `payload-pglite` (bin)  | The command                                                                                      | Yes          |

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
	/** @description Postgresql://postgres:postgres@127.0.0.1:<port>/postgres?sslmode=disable. */
	readonly url: string
	/**
	 * @description Stops the socket, flushes the data and releases the lock. Safe to call more than
	 * once.
	 */
	readonly close: () => Promise<void>
}
```

Starts PGlite behind a loopback socket on a port the operating system picks. The socket serves one connection at a time. It installs no process signal handlers and reads no environment variables; close it yourself, after the clients that use it.

Throws `PGliteStartError`.

## `PGliteStartError`

```ts
class PGliteStartError extends Error {
	readonly name: 'PGliteStartError'
	readonly code: 'INVALID_DIRECTORY' | 'DATABASE_BUSY' | 'DATABASE_UNAVAILABLE'
	readonly cause?: unknown // the underlying failure, when there is one
}
```

| Code                   | Meaning                                             |
| ---------------------- | --------------------------------------------------- |
| `INVALID_DIRECTORY`    | `dataDir` is empty or blank                         |
| `DATABASE_BUSY`        | Another process holds the directory's lock          |
| `DATABASE_UNAVAILABLE` | The engine, socket or directory failed; see `cause` |

Messages are safe to show to a developer; they contain no paths or driver output.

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

| Environment variable      | Read by the command | Set for your command | Meaning                                                        |
| ------------------------- | ------------------- | -------------------- | -------------------------------------------------------------- |
| `PAYLOAD_PGLITE_DATA_DIR` | ✅                  | passed through       | Data directory, relative to `--cwd`. Default `.cache/pglite`.  |
| `NODE_ENV`                | ✅                  | passed through       | `production` makes the command refuse to run.                  |
| `PAYLOAD_PGLITE_URL`      |                     | ✅                   | The database's URL. Pass it to `withPGlite` or `pglitePlugin`. |
| `DATABASE_URL`            |                     | ✅ (overridden)      | The same URL, for tools that read the conventional name.       |

| Exit code      | When                                                             |
| -------------- | ---------------------------------------------------------------- |
| your command's | Your command exited normally                                     |
| 128 + n        | Your command was ended by signal n                               |
| 127            | Your command couldn't be started (not found, not executable)     |
| 1              | Usage error, production, or the database couldn't start or close |
| 0              | `--help`                                                         |

SIGINT, SIGTERM and SIGHUP are forwarded to your command; ten seconds later, a command that hasn't exited is killed. The database closes after your command exits.
