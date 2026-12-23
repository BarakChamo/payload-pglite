---
lat:
  require-code-mention: true
---

# Tests

Key test specifications: the behaviors whose failure would break production safety, data isolation, or the one-session model. Each leaf is tied to its test by an `@lat:` comment.

Suites run with no external services. Unit tests ([[test/unit]]) use fakes for pools and adapters; integration tests ([[test/int]]) run real PGlite over `pg` and a real Payload on both adapters, through both the wrapper and the plugin. Example apps ([[examples]]) and Playwright admin tests ([[test/e2e]]) also run in CI on Payload 3 and 4. [[TESTING.md]] lists every suite and recent results.

The integration project deliberately does not set `PAYLOAD_FORCE_DRIZZLE_PUSH`, so [[tests#Payload end to end#Every fresh database gets its schema]] proves the wrapper forces the push by itself.

## Production safety

Tests that guarantee a deployed config, bundle and error output are unaffected by the package.

### Root entry never loads the engine

Importing the root entry loads no `@electric-sql/*` or `proper-lockfile` module; a companion test proves the import detector itself can fail.

### Passes the adapter through without a URL

`withPGlite` without `url` returns the very same adapter object, so a deployed config runs the adapter as shipped.

### Keeps credentials out of option errors

A rejected non-loopback URL containing a password does not appear in the thrown error message.

## Adapter fit

Tests of how the wrapper reshapes an initialised Postgres adapter for one PGlite connection.

### Uses one connection and the wait timeout

Pool options get the PGlite URL, `max: 1` and the configured timeout, while unrelated pool options such as `ssl` are kept.

### Refuses forceUseVercelPostgres

Init throws for `forceUseVercelPostgres: true`, whose Neon WebSocket driver PGlite cannot serve.

### Refuses Payload before 3.94

Init throws when the adapter lacks `findDocumentLocks`, the transaction-aware lock lookup a single connection needs.

### Drains the previous pool before a reconnect

For an adapter that builds a new pool per connect, the old pool is fully drained before the new connect runs.

### Destroy drains and forgets a kept pool

For an adapter that keeps its pool, destroy drains it and clears `pool`, so the next connect builds a fresh one.

### Waits for every socket when draining

`drainPool` resolves only after every pooled socket's `remove` event, not merely when `end()` settles.

### Explains a wait for the single connection

A queued checkout that times out fails with `PGliteConnectionWaitError`, with the original pg-pool error as `cause`.

### Forces the push once per database

The first connect to a URL runs with `PAYLOAD_FORCE_DRIZZLE_PUSH=true`; a second connect to the same URL does not.

### Restores the push setting after overlapping connects

A pre-existing `PAYLOAD_FORCE_DRIZZLE_PUSH` value is restored after concurrent first connects, not overwritten or deleted.

### Retries the forced push after a failed connect

A first connect that throws is not recorded, so the next connect to that URL is forced again.

## Engine

Tests of `startPGlite`, the session proxy, the gate, COPY refusal and directory ownership.

### Scans protocol messages across chunk boundaries

The message scanner reports each message's type and first body byte identically whether fed whole or byte by byte.

### The gate hands turns over first come, first served

Waiters receive the turn in arrival order when the holder releases it.

### Keeps concurrent clients apart

Concurrent parameterized queries from several clients through the proxy each receive their own results.

### A transaction holds the session until it ends

Another client's query waits while a transaction is open and runs after it commits.

### A client that dies mid-transaction is rolled back

A client destroyed inside a transaction leaves no writes, and the next client is served.

### Rolls back a transaction exec leaves open

`exec` that leaves a transaction open throws, rolls it back, and the database stays usable.

### Session state is shared between clients

Named prepared statements live in the one session, so a second client preparing the same name fails.

### Recognises COPY FROM STDIN as Postgres reads it

COPY FROM STDIN after strings, quoted names, dollar quotes or nested comments holding `;` or `--` is recognised, and the same words inside them or in a subquery are not.

### Cancels a request waiting for its turn

A cancel for a client queued behind another's transaction fails its query with 57014, over both protocols, and the client keeps working; each client has its own backend key.

### COPY FROM STDIN is refused and the database stays up

Over the simple protocol, COPY FROM STDIN returns the refusal error and other clients keep working.

### COPY FROM STDIN is refused in-process

`query` and `exec` reject COPY FROM STDIN before PGlite sees it, where it would block Node.js.

### Refuses a second owner of a data directory

A second `startPGlite` on a locked directory fails with `DATABASE_BUSY`.

### Releases the lock when startup fails

When engine initialisation fails, the directory lock is released so a later start succeeds.

### Ignores a stale owner record

An owner record naming a process that no longer runs is ignored rather than reported as the holder.

## Command

Tests that run the `payload-pglite` command as a child process, from source through tsx.

### Refuses production

With `NODE_ENV=production` and no switch-off, the command exits 1 before creating any database state.

### Runs untouched when switched off

With `PAYLOAD_PGLITE=off`, the command runs its child without PGlite, even in production.

### Reuses an enclosing command's database

A nested command with `PAYLOAD_PGLITE_URL` already set runs on that URL instead of starting another database.

### Waits for a holder that is still starting

A command finding the directory locked but no owner record waits, then joins the holder once it records itself, instead of exiting 1.

### Joins a database another process has open

A second command on a held directory joins the running database, and both processes keep reading and writing.

### Forwards termination and closes the database after

SIGTERM reaches the child, and the database closes, releasing its directory, only after the child exits.

## Payload end to end

Tests that boot a real Payload through the wrapper and the plugin on both Postgres adapters.

### Every fresh database gets its schema

Two fresh databases with the same schema, booted one after the other in one process, both get their tables.

### Survives repeated hot reloads

Repeated reconnects replacing the pool keep Payload serving requests on the single connection.

### A forgotten req fails fast with an explanation

A nested Local API call that omits `req` inside a transaction fails with `PGliteConnectionWaitError` instead of hanging.

### A long transaction elsewhere delays Payload without failing it

Another client's transaction that outlasts `connectionTimeoutMs` delays Payload's queries until it commits, without a timeout error.
