# Testing

No accounts, servers or Docker are needed: every suite runs on PGlite, in memory or in a temporary directory, through the real `pg` wire driver and Payload's own Postgres adapters.

| Suite                      | What it covers                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/unit` (46)           | Option checks (loopback hosts only, `postgres://` only, credentials kept out of errors); the adapter fit (one connection, read replicas off, `forceUseVercelPostgres` refused, untouched without a URL); pool draining on reconnect and destroy; the connection-wait error; the plugin's slug and order; the root entry never loading the engine; the command's arguments |
| `test/int/server` (7)      | `startPGlite` over `pg`: two checkouts isolated, 32 concurrent parameterized queries, commits surviving a restart, rollbacks, the directory lock refusing a second owner, in-memory databases, sanitized startup failures that release the lock, idempotent `close`                                                                                                       |
| `test/int/launcher` (5)    | The `payload-pglite` command as a child process: the URL handed to the command under both names, its exit code, signals forwarded and the database closed after, `--help`, a missing command, a command that cannot start (127), `NODE_ENV=production` refused                                                                                                            |
| `test/int/payload` (18)    | A real Payload on both `@payloadcms/db-postgres` and `@payloadcms/db-vercel-postgres`, through the wrapper and the plugin: relationships, nested hook writes in the request, 20 concurrent requests on one connection, rollbacks, document locks, drafts and versions, hot reloads, the forgotten-`req` error, teardown                                                   |
| `examples/*` (13)          | Each example's own tests: the shop's stock in one transaction, the Vercel docs site's auth and drafts, test isolation and the forgotten `req`, and migrations created, applied and evolved through the Payload CLI under `payload-pglite` with `push: false`                                                                                                              |
| `test/e2e` (Playwright, 3) | The dev app started through `payload-pglite`: seeded posts in the admin list, a post published in the admin with its audit entry, a draft saved in the admin                                                                                                                                                                                                              |

## Results (2026-12-06, release 0.1.0)

Payload 4 = 4.0.0-beta.12; Payload 3 = 3.94.2 (via `scripts/test-payload3.sh`). PGlite 0.5.16, pglite-socket 0.2.19, Node 24.

|                                          | Payload 4 | Payload 3      |
| ---------------------------------------- | --------- | -------------- |
| format + lint + knip + typecheck + build | ✅        | ✅ (typecheck) |
| unit                                     | ✅ 46/46  | ✅ 46/46       |
| int (incl. examples)                     | ✅ 43/43  | ✅ 43/43       |
| e2e                                      | ✅ 3/3    | ✅ 3/3         |

## Notes

- `@payloadcms/drizzle` remembers the last schema it pushed, per process. A second fresh database with the same schema in one test process would otherwise be left empty, so the integration project sets `PAYLOAD_FORCE_DRIZZLE_PUSH=true`. Do the same in your own tests: [docs/testing.md](docs/testing.md).
- Booting Payload pushes the whole schema into a fresh database. That takes seconds locally and longer on slow CI runners, so integration hooks have a 120 s timeout.
- The migrations example runs the real Payload CLI in a copy of the example under `.tmp/`, so generated migrations never land in the repository.
- The dev app runs behind portless at `payload-pglite.localhost`, and e2e at `payload-pglite-e2e.localhost`. In CI or with `PORTLESS=0`, plain ports are used. E2E keeps its database in `.cache/pglite-e2e` and starts from an empty one each run.
