# Launcher

The `payload-pglite [--cwd <dir>] <command> [args...]` executable starts or finds the checkout's database and runs one development command against it.

[[src/bin.ts]] parses arguments with [[src/launcher.ts#parseInvocation]] and delegates to [[src/launcher.ts#runWithPGlite]]. The environment is read once, at startup, in [[src/env.ts#inheritedEnvironment]], and passed through to the child unchanged except for the URL variables.

## Database resolution

[[src/launcher.ts#runWithPGlite]] decides which database the child gets, in a fixed order whose first match wins.

1. `PAYLOAD_PGLITE=off`: no database; the command runs with the environment as is, even in production. This is how one script (`"seed": "payload-pglite tsx seed.ts"`) also serves staging.
2. `NODE_ENV=production`: refused with exit 1, so a forgotten `PAYLOAD_PGLITE=off` fails loudly instead of seeding a throwaway database ([[tests#Command#Refuses production]]).
3. `PAYLOAD_PGLITE_URL` already set: the child runs on that database. Nested commands (a Turborepo task, an app script under an outer `payload-pglite`) reuse the outer database instead of starting another.
4. The data directory is held by a running `payload-pglite` or `startPGlite`: start fails with `DATABASE_BUSY` and an owner record, and the child joins that URL. This is what lets seeds, migrations and `psql` run while the dev server is up ([[tests#Command#Joins a database another process has open]]). A holder takes the lock before its database is up and records itself only once it is, so [[src/launcher.ts#startOrFind]] retries a busy directory with no record yet for up to [[src/launcher.ts#OWNER_WAIT_MS]], then joins ([[tests#Command#Waits for a holder that is still starting]]).
5. Otherwise: start a database in `PAYLOAD_PGLITE_DATA_DIR` ([[src/env.ts#dataDirSetting]], default `.cache/pglite`, relative to `--cwd`), and close it after the child exits.

The child gets the URL as both `PAYLOAD_PGLITE_URL` and `DATABASE_URL`, the latter overriding any configured value so development never reaches a shared database.

A directory still busy with no record after the wait (a holder older than 0.2, which never records itself) makes the command exit 1 with the busy message. If the holder releases the lock instead, for example after a failed start, the next retry starts the database here.

## Child process and signals

The child is spawned directly (no shell) with inherited stdio; the command forwards signals and mirrors the child's exit status.

SIGINT, SIGTERM and SIGHUP are forwarded to the child; ten seconds after the first, a child that has not exited is killed with SIGKILL. A database the command started is closed only after the child exits ([[tests#Command#Forwards termination and closes the database after]]).

Exit codes: the child's own code; `128 + n` when the child ended by signal `n`; 127 when it could not be started; 1 for usage errors, production refusal, or a database that failed to start or close; 0 for `--help`. Arguments after the command are the command's own, even if they look like `--cwd` ([[src/launcher.ts#USAGE]] documents the user-facing contract).
