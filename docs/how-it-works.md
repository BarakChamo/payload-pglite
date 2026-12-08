# How it works

## The pieces

```text
payload-pglite next dev
│
├─ PGlite             Postgres compiled to WebAssembly, in this process, data in .cache/pglite
├─ socket server      speaks the Postgres wire protocol, on loopback
├─ session proxy      127.0.0.1:<port the OS picked>: clients take turns on PGlite's one session
├─ directory lock     .cache/pglite.lock, so no second process opens the same data
├─ owner record       .cache/pglite/.payload-pglite.json: this process and its URL
│
├─ next dev           PAYLOAD_PGLITE_URL=postgresql://postgres:postgres@127.0.0.1:<port>/postgres?…
│  └─ Payload
│     └─ withPGlite(postgresAdapter(...))   node-postgres pool, max 1  ──► proxy
│
└─ (another terminal) payload-pglite tsx seed.ts   finds the owner record, joins  ──► proxy
```

PGlite is a full Postgres (not an emulation) that runs as a WebAssembly module inside a Node.js process. `@electric-sql/pglite-socket` puts the Postgres wire protocol in front of it, so ordinary drivers such as node-postgres connect to it like any server. That is what lets Payload use its own adapter unchanged: the adapter doesn't know it isn't talking to a server.

## One session, many clients

PGlite is a single-session engine: one backend, one transaction at a time. The socket server in front of it hands every connection's protocol messages to that one session in arrival order, so two connections' requests would interleave inside it: one client's parameters bound to the other's statement, one client's query landing in the other's transaction.

The session proxy prevents that. Every client connects to the proxy, which gives each its own connection to the socket server but lets only one of them send at a time. A client takes the session with its first message and keeps it until it is idle again, which the proxy reads from the protocol itself: every request answered (each simple query and each Sync gets a ReadyForQuery back), no extended-protocol batch half sent, and the last ReadyForQuery reporting no open transaction. Then the next waiting client goes. A client that disconnects inside a transaction has it rolled back, and the session moves on.

What clients share, because there is one session:

- **Settings changed with `SET`, and temporary tables**, are visible to every other client.
- **Named prepared statements** live in the one session, so two clients can't prepare a statement under the same name: the second gets `prepared statement "…" already exists`. Unnamed statements, which node-postgres and Payload's adapters use, are kept apart by the turn-taking.
- **LISTEN/NOTIFY** works within one client, but not between clients: a `NOTIFY` from one client is never delivered to another client's `LISTEN`.

Payload's adapters use none of these.

How long a turn can last: a transaction holds the session until it ends, however long that is. Every other client waits for it, the dev server included, and `connectionTimeoutMs` doesn't apply, because the waiting client already has its connection; only the session is busy. A `BEGIN` left open in `psql` makes the dev server wait until it is committed or rolled back.

Cancelling a query (Ctrl+C in `psql`) works while the query is still waiting for its turn: it fails with `canceling statement due to user request`, and the client stays connected. Each client gets its own backend key, so a cancel reaches only the connection it names. A statement that is already running can't be cancelled, because PGlite blocks the whole process while it runs.

## COPY FROM STDIN is refused

PGlite can't receive COPY data over a connection. Its backend tries to read the rows before the client has sent them, fails with `protocol synchronization was lost`, and stops answering every client; in-process, it blocks Node.js itself. So `COPY … FROM STDIN` never reaches PGlite. The session proxy recognises it in a simple query or a Parse message, reading strings, quoted names, dollar quotes and comments as Postgres does, and sends PGlite a statement that fails with an explanation instead, so the client gets an ordinary error and the database keeps serving everyone. `query` and `exec` refuse it before running anything. Load rows with `INSERT` (multi-row `VALUES` is fast). `COPY … TO STDOUT` works.

The wrapper still sets Payload's pool to one connection. A second pooled connection would only wait for the first: the session is serialized either way, and a nested call that forgot `req` would wait silently instead of failing with an explanation. Read replicas are switched off for the same reason: each opens another pool.

## Finding a running database

A persistent database writes `.payload-pglite.json` into its data directory: the process id, its command line, when it started and its URL. A second `payload-pglite` on the same directory can't take the lock; it reads the record, checks that the process is alive, and runs its command on that URL instead. A process takes the lock before its database is up and writes the record once it is, so a command that finds the lock but no record yet waits for it, up to 30 seconds. The record is removed on close; a record left by a crash names a dead process and is ignored.

## Schema push on a new database

Payload's Postgres adapters push the development schema on connect, but skip a push identical to the last one they pushed in this process. That's what keeps hot reloads fast, and what would leave a second fresh database (a test that starts over) with no tables. The wrapper forces the push on the first connect to each PGlite database, which it tells apart by a tag in the URL (`application_name=payload-pglite-<id>`), and leaves later connects to the usual skip.

## Reconnects and shutdown

Payload's adapters create their pool on `connect`. In a Next.js dev server, a hot reload can call `connect` again:

- `@payloadcms/db-vercel-postgres` builds a new pool on every `connect`.
- `@payloadcms/db-postgres` keeps its pool across connects, and its `destroy` doesn't end it.

Either way, a second pool would wait forever for the connection the first still holds. The wrapper drains the previous pool before a reconnect and on `destroy`: it ends the pool and waits until every socket has actually closed (node-postgres's `end()` resolves before its sockets finish closing). After `destroy` it also clears `db-postgres`'s cached pool, so the next `connect` builds a fresh one.

Pools are recognised by their shape, not with `instanceof`: the adapter creates them from its own copy of `pg`, which may not be the copy this package would import.

## Explained waits

node-postgres queues a request for a connection when the pool's one connection is busy. If the request waits longer than `connectionTimeoutMillis`, node-postgres fails it with `timeout exceeded when trying to connect`. The wrapper sets that timeout to `connectionTimeoutMs` (30 s by default) and replaces the message with `PGliteConnectionWaitError`, which says what almost always causes it in development: a nested Local API call that didn't pass `req`. The original error is its `cause`.

## Why production is untouched

- The wrapper decides once, when the config is built: no `url`, no change. It returns your adapter object itself.
- The root entry (`payload-pglite`) imports nothing from PGlite, its socket server, the lock library or Node's built-ins. Bundlers that trace your Payload config pull in a few kilobytes of plain JavaScript and nothing else.
- The engine is in `payload-pglite/server` and the command, which only development and tests import. `@electric-sql/*` are optional peer dependencies, installed as dev dependencies.

## What PGlite is not

- **Not a production database.** One process, one session.
- **Not a model of your production's concurrency.** Row locks, isolation and deadlocks between concurrent transactions don't happen when transactions take turns; test those against a real Postgres.
- **Not PostGIS.** PGlite has no PostGIS, so `point` fields, which need it on Postgres, don't work. This package loads no other extensions either; Payload's adapters need none for anything else.
- **Not a COPY target.** `COPY … FROM STDIN` (psql's `\copy … from`, `pg-copy-streams`, `pg_restore` of a plain dump with data) is refused; see above. `COPY … TO STDOUT` works.
- **Not shared.** The socket listens on loopback only; it has no authentication beyond that. Don't expose it to a network or another container.
