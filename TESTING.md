# Testing

Every suite runs on PGlite, in memory or in a temporary directory, through the real `pg` wire driver and Payload's own Postgres adapters. You don't need Docker, a server or any accounts.

Each suite, with its number of tests:

- **`test/unit`** (80): option checks (loopback hosts only, `postgres://` only, credentials kept out of errors); the adapter fit (one connection, read replicas off, `forceUseVercelPostgres` refused, untouched without a URL); pool draining on reconnect and destroy; the connection-wait error; the plugin's slug and order; the root entry never loading the engine; the command's arguments and usage; the protocol scanner across chunk boundaries; the session gate's order and release; the schema push forced once per database, with the environment restored; recognising `COPY … FROM STDIN` (comments, multiple statements, pg_dump's form, strings, quoted names and dollar quotes holding `;` or `--`, and look-alikes it must not refuse) and the Query and Parse messages sent in its place.
- **`test/int/server`** (7): `startPGlite` over `pg`: two checkouts isolated, 32 concurrent parameterized queries, commits surviving a restart, rollbacks, the directory lock refusing a second owner, in-memory databases, sanitized startup failures that release the lock, idempotent `close`.
- **`test/int/launcher`** (9): the `payload-pglite` command as a child process: the URL handed to the command under both names, its exit code, signals forwarded and the database closed after, `--help`, a missing command, a command that cannot start (127), `NODE_ENV=production` refused, `PAYLOAD_PGLITE=off` running the command untouched, a nested command reusing the outer database, a second command joining a running database and writing to it while another client reads, and waiting for a holder that has the lock but hasn't recorded itself yet.
- **`test/int/session`** (10): several clients on one database through the session proxy: 60 concurrent parameterized queries from three clients kept apart, a transaction holding the session until it commits, a client dying mid-transaction rolled back, an SSL request refused, `query` and `exec` in turn with clients and refused inside a transaction, a leaked transaction rolled back, a wipe under a connected client, a query waiting for its turn cancelled over both protocols; the owner record naming a busy directory's holder and its URL, and a stale record ignored.
- **`test/int/protocol`** (8): protocol corners through the session proxy: `COPY … TO STDOUT`; LISTEN/NOTIFY within one client and not across clients; `SET`, temporary tables and named prepared statements shared through the one session, unnamed statements kept apart; a client's long transaction holding Payload past `connectionTimeoutMs` without failing it.
- **`test/int/copy`** (4): `COPY … FROM STDIN` refused with an explanation over the simple protocol, over the extended protocol keeping the statement name, inside a transaction that then rolls back, and in-process, with the database still serving every client afterwards.
- **`test/int/fresh-database`** (2): two fresh databases with the same schema booted one after the other in one process, on both adapters, without `PAYLOAD_FORCE_DRIZZLE_PUSH`: both get their tables.
- **`test/int/payload`** (22): a real Payload on both `@payloadcms/db-postgres` and `@payloadcms/db-vercel-postgres`, through the wrapper and the plugin: relationships, nested hook writes in the request, 20 concurrent requests on one connection, rollbacks, document locks, drafts and versions, hot reloads, a `pg` client reading and writing alongside Payload, a wipe through `exec` and a reseed without restarting, the forgotten-`req` error, teardown.
- **`examples/*`** (14): each example's own tests: the shop's stock in one transaction, the Vercel docs site's auth and drafts, test isolation, a seed re-run after a wipe and the forgotten `req`, and migrations created, applied and evolved through the Payload CLI under `payload-pglite` with `push: false`.
- **`test/e2e`** (Playwright, 3): the dev app started through `payload-pglite`: seeded posts in the admin list, a post published in the admin with its audit entry, a draft saved in the admin.

## Results (2026-12-08, release 0.2.3)

Payload 4 = 4.0.0-beta.12; Payload 3 = 3.94.2 (via `scripts/test-payload3.sh`). PGlite 0.5.16, pglite-socket 0.2.19, Node 26.

|                                          | Payload 4 | Payload 3      |
| ---------------------------------------- | --------- | -------------- |
| format + lint + knip + typecheck + build | ✅        | ✅ (typecheck) |
| unit                                     | ✅ 80/80  | ✅ 80/80       |
| int (incl. examples)                     | ✅ 76/76  | ✅ 76/76       |
| e2e                                      | ✅ 3/3    | ✅ 3/3         |

## Notes

- `@payloadcms/drizzle` remembers the last schema it pushed, per process. The integration project deliberately does not set `PAYLOAD_FORCE_DRIZZLE_PUSH`, so `test/int/fresh-database` proves that `withPGlite` forces the push on each new database by itself.
- Booting Payload pushes the whole schema into a fresh database. That takes seconds locally and longer on slow CI runners, so integration hooks have a 120 s timeout.
- The migrations example runs the real Payload CLI in a copy of the example under `.tmp/`, so generated migrations never land in the repository.
- The dev app runs behind portless at `payload-pglite.localhost`, and e2e at `payload-pglite-e2e.localhost`. In CI or with `PORTLESS=0`, plain ports are used. E2E keeps its database in `.cache/pglite-e2e` and starts from an empty one each run.
