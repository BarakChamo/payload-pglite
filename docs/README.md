# payload-pglite docs

New here? Start with the [quick start](../README.md#quick-start).

| Page                                  | What's in it                                                                                                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Adapters](adapters.md)               | `withPGlite` and `pglitePlugin`: which adapters, every option, what changes and what is refused                                                                                      |
| [Development](development.md)         | The `payload-pglite` command: dev servers, the Payload CLI, seeding while the dev server runs, one script for local and deployed, data directories, worktrees, monorepos and signals |
| [Testing](testing.md)                 | `startPGlite` in Vitest or Jest: in-memory databases, one Payload per file, SQL alongside Payload, wiping and re-seeding, transactions, parallel suites and CI                       |
| [Migrations](migrations.md)           | Schema push vs migrations, and generating and running migrations against PGlite                                                                                                      |
| [How it works](how-it-works.md)       | The socket, the shared session, joining a running database, reconnects, explained waits, and why production stays untouched                                                          |
| [Troubleshooting](troubleshooting.md) | Every error this package raises, what causes it, and the fix                                                                                                                         |
| [API reference](api.md)               | Every export, type, error, environment variable and command-line argument                                                                                                            |

## Examples

Complete, tested apps you can copy from:

- [Shop](../examples/shop): an existing app with `withPGlite`. Orders take stock in the same transaction, a refused order changes nothing, and concurrent orders never oversell.
- [Vercel Postgres with the plugin](../examples/vercel-plugin): `vercelPostgresAdapter` with `pglitePlugin`. Editors sign in, drafts stay private, and published pages are public.
- [Testing](../examples/testing): one in-memory database per Vitest file, real rollbacks, a seed re-run after a wipe, and how a forgotten `req` fails fast.
- [Migrations](../examples/migrations): generate, apply and evolve migrations through the Payload CLI under `payload-pglite`.
