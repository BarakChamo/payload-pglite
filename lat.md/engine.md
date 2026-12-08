# Engine

How `payload-pglite/server` runs PGlite so that many ordinary Postgres clients can share its single session safely.

## Starting a database

[[src/server.ts#startPGlite]] starts PGlite, its socket server and the session proxy on loopback, in memory or in a locked data directory.

With a `dataDir` it creates the directory, takes the lock, then loads PGlite and `@electric-sql/pglite-socket` by dynamic import. The socket server and the proxy each bind `127.0.0.1` on port 0, so the OS picks ports and parallel checkouts or test files never collide. The returned URL points at the proxy, uses `sslmode=disable`, and carries a random `application_name` tag that identifies this database for [[adapter#First schema push]].

It installs no signal handlers and reads no environment variables: lifecycle belongs to the caller ([[launcher]] or a test). `close` tears everything down in order (proxy, socket server, engine, owner record, lock), every step in a `finally`, and is idempotent. A failed start closes whatever had started and releases the lock ([[tests#Engine#Releases the lock when startup fails]]).

Failures are [[src/server.ts#PGliteStartError]] with a [[src/server.ts#PGliteStartErrorCode]]: `INVALID_DIRECTORY`, `DATABASE_BUSY` (with `owner` when recorded), or `DATABASE_UNAVAILABLE`. Messages contain no paths, URLs or driver output; details are in `cause`.

The socket server's `maxConnections` is set to 1000 as a ceiling only, marked in code as a `shortcut:`, since the proxy already serializes sessions.

## Session proxy

[[src/session.ts#startSessionProxy]] sits in front of the socket server and gives PGlite's one session to one client at a time, handing it over only when that client is idle.

PGlite is a single-session engine, and the socket server hands every connection's messages to that session in arrival order. Without the proxy, two clients' extended-protocol messages interleave: one client's parameters bind to another's statement, and one client's query lands in another's transaction. Each client gets its own upstream connection, but only the holder of the [[src/gate.ts#SessionGate]] may send.

[[src/session.ts#proxySession]] tracks idleness from the protocol itself:

- Each Query, Sync or FunctionCall ([[src/protocol.ts#REQUESTS]]) expects one ReadyForQuery back; the startup message counts as one request.
- Parse, Bind, Describe, Execute, Close or Flush ([[src/protocol.ts#BATCH_MESSAGES]]) leave an extended-protocol batch open until the next Sync.
- The last ReadyForQuery's status byte must be `I` (no open transaction).

A client takes the gate with its first complete message and keeps it until all three conditions hold and nothing is queued or partially received. So a transaction holds the session until it ends, however long that is ([[tests#Engine#A transaction holds the session until it ends]]).

[[src/protocol.ts#scanMessages]] follows message boundaries without copying bodies, reading just the type and first body byte, across arbitrary chunk splits ([[tests#Engine#Scans protocol messages across chunk boundaries]]). Client messages are forwarded only whole, so each passes [[engine#COPY FROM STDIN refusal]] first.

Before startup, SSL and GSS encryption requests are answered `N` (refused) rather than hanging. When a client disconnects inside a transaction, the socket server rolls it back and the gate is released ([[tests#Engine#A client that dies mid-transaction is rolled back]]).

### Cancelling

A cancel request (Ctrl+C in `psql`) fails a client's requests that are still waiting for their turn; a statement already running cannot be cancelled.

Verified by measurement: PGlite blocks the Node.js event loop while a statement runs, so nothing in-process can interrupt it. PGlite also gives every connection the same BackendKeyData, so [[src/session.ts#proxySession]] rewrites it during startup with a per-client process id and random secret, and registers that key with the proxy.

A cancel naming a client that is queued at the gate, with no extended-protocol batch half sent, drops its queued messages, leaves the gate's queue, and answers them as Postgres answers cancelled statements: [[src/protocol.ts#cancelledReplies]] sends SQLSTATE 57014 per simple query and per batch, and a ReadyForQuery per request. The client stays connected ([[tests#Engine#Cancels a request waiting for its turn]]). Any other cancel is ignored, and the cancel connection is closed without a reply, as in Postgres.

### What clients share

Clients share one Postgres session, so session-scoped state leaks between them; Payload's adapters use none of it.

- `SET` settings and temporary tables are visible to every client.
- Named prepared statements collide across clients (`prepared statement "…" already exists`); unnamed statements, which node-postgres and Payload use, are kept apart by turn-taking ([[tests#Engine#Session state is shared between clients]]).
- LISTEN/NOTIFY works within one client, never across clients.

## Session gate

[[src/gate.ts#SessionGate]] is a first-come, first-served turn shared by proxied connections and in-process calls.

`acquire` is re-entrant for the current holder; `release` either passes the turn to the next waiter or removes a waiter that left before its turn ([[tests#Engine#The gate hands turns over first come, first served]]).

## In-process query and exec

`query` and `exec` on a [[src/server.ts#RunningPGlite]] run SQL directly on the engine, in turn with connected clients, for tests and tools.

They exist so tests can inspect, wipe or prepare tables while Payload keeps running, without opening a connection. Both throw immediately if a transaction is already open, instead of waiting for it: in a test, that transaction is usually the caller's own and waiting would deadlock. A transaction must begin and end within one call; one left open is rolled back and the call throws ([[tests#Engine#Rolls back a transaction exec leaves open]]).

## COPY FROM STDIN refusal

`COPY … FROM STDIN` is refused before it reaches PGlite, because trying it stops the database for every client.

PGlite's backend tries to read COPY rows before the client has sent them, fails with `protocol synchronization was lost` and stops answering; in-process it blocks Node.js itself. [[src/copy.ts#isCopyFromStdin]] splits the SQL into top-level statements the way Postgres reads it ([[src/copy.ts#topLevelStatements]]): strings including `E'…'`, quoted identifiers, dollar-quoted bodies, nested block comments and parenthesised groups are skipped, so a `;` or `--` inside them is not structure and a subquery reading a table named `stdin` is not a COPY ([[tests#Engine#Recognises COPY FROM STDIN as Postgres reads it]]). On the wire, [[src/copy.ts#guarded]] replaces a Query or Parse carrying it with a `DO` block that raises [[src/copy.ts#COPY_FROM_STDIN_REFUSED]] as `feature_not_supported`, so the client gets an ordinary error in protocol order and the session stays up. A Parse keeps its statement name so later Bind/Execute messages still match ([[tests#Engine#COPY FROM STDIN is refused and the database stays up]]). In-process, `query` and `exec` throw before running anything ([[tests#Engine#COPY FROM STDIN is refused in-process]]).

`COPY … TO STDOUT` is not affected and works.

A COPY inside a `DO` or function body is skipped with the body; that is safe, because PGlite itself rejects it (`cannot COPY to/from client in PL/pgSQL`) and keeps serving.

## Directory ownership

A persistent data directory has exactly one writer, enforced by a lock, and an owner record lets other processes find and join it.

[[src/server.ts#startPGlite]] takes a `proper-lockfile` lock on the directory with no retries. A second start on a locked directory fails with `DATABASE_BUSY` ([[tests#Engine#Refuses a second owner of a data directory]]).

[[src/owner.ts#ownerRecord]] writes [[src/owner.ts#OWNER_FILE]] into the directory after the database starts: pid, a readable command line, start time and URL. [[src/owner.ts#readOwner]] returns it only if well-formed and the pid is alive (EPERM counts as alive), so a record left by a crash is ignored ([[tests#Engine#Ignores a stale owner record]]). The record is removed on `close`.

The URL in the record is usable only from the same machine, which is fine because the proxy listens on loopback with no authentication. Nothing must expose it to a network or another container.
