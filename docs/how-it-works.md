# How it works

## The pieces

```text
payload-pglite next dev
│
├─ PGlite             Postgres compiled to WebAssembly, in this process, data in .cache/pglite
├─ socket server      speaks the Postgres wire protocol on 127.0.0.1:<port the OS picked>
├─ directory lock     .cache/pglite.lock, so no second process opens the same data
│
└─ next dev           PAYLOAD_PGLITE_URL=postgresql://postgres:postgres@127.0.0.1:<port>/postgres
   └─ Payload
      └─ withPGlite(postgresAdapter(...))   node-postgres pool, max 1  ──► socket
```

PGlite is a full Postgres (not an emulation) that runs as a WebAssembly module inside a Node.js process. `@electric-sql/pglite-socket` puts the Postgres wire protocol in front of it, so ordinary drivers such as node-postgres connect to it like any server. That is what lets Payload use its own adapter unchanged: the adapter doesn't know it isn't talking to a server.

## One connection

PGlite is a single-session engine, and the socket server serves one client connection at a time: concurrent connections would interleave their protocol messages. So the wrapper sets the adapter's pool to one connection, and every query in the process takes its turn on it. Payload already runs each Local API operation inside one transaction on one connection, so this costs nothing in correctness; it serializes work that production would run side by side.

Read replicas are switched off for the same reason: each opens another pool.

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

- **Not a production database.** One process, one connection.
- **Not a model of your production's concurrency.** Row locks, isolation and deadlocks between concurrent transactions don't happen with one connection; test those against a real Postgres.
- **Not PostGIS.** PGlite has no PostGIS, so `point` fields, which need it on Postgres, don't work. This package loads no other extensions either; Payload's adapters need none for anything else.
- **Not shared.** The socket listens on loopback only; it has no authentication beyond that. Don't expose it to a network or another container.
