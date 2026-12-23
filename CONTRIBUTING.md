# Contributing

Issues and pull requests are welcome. For anything bigger than a fix, open an issue first so we can agree on the approach.

## Setup

You need [Bun](https://bun.sh) and Node 24.22.3 or later in 24, or 26.13.1 and later (the repository develops against Payload 4, which doesn't support Node 22).

```bash
bun install
npm run setup:hooks  # pre-commit: format, lint and Markdown checks on staged files
npm run dev          # http://payload-pglite.localhost/admin, on PGlite
npm run check        # what CI checks, except e2e and the Payload 3 and Node 22 runs
```

The dev app and every test run on PGlite, so you don't need a database.

| Command                             | What it does                                                                                                    |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                       | The dev app behind [portless](https://portless.sh), started through this package's own `payload-pglite` command |
| `npm run dev:direct -- --port 3000` | The dev app without portless                                                                                    |
| `npm run dev:payload <command>`     | The Payload CLI against the dev app's database (`npm run dev:payload migrate:status`)                           |
| `npm test`                          | Unit and integration tests, including every example                                                             |
| `npm run test:e2e`                  | Playwright tests of the admin UI on PGlite                                                                      |
| `scripts/test-payload3.sh all`      | Everything again, against Payload 3                                                                             |

The dev app keeps its data in `.cache/pglite`; delete it to start over.

## Code quality

| Command                | What it runs                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------ |
| `npm run check`        | Everything below, then unit and integration tests and the build                            |
| `npm run check:static` | Format check, lint, Markdown lint, knip and typecheck (the CI "quality" job)               |
| `npm run fix`          | The fixers: oxfmt, `oxlint --fix`, `rumdl check --fix`                                     |
| `npm run format`       | [oxfmt](https://oxc.rs/docs/guide/usage/formatter) (tabs, 100 columns)                     |
| `npm run lint`         | [oxlint](https://oxc.rs/docs/guide/usage/linter), with type-aware rules (`.oxlintrc.json`) |
| `npm run lint:md`      | [rumdl](https://github.com/rvben/rumdl) for Markdown (`.rumdl.toml`)                       |
| `npm run knip`         | [knip](https://knip.dev): unused files, exports and dependencies (`knip.jsonc`)            |
| `npm run typecheck`    | TypeScript 7                                                                               |

Lint findings are fixed, not suppressed. A rule that doesn't fit this codebase is turned off in `.oxlintrc.json`, with the reason next to it.

## Ground rules

- **The root entry stays engine-free.** `src/index.ts` and what it imports must not import `@electric-sql/*`, `proper-lockfile` or `node:*`; `test/unit/index.test.ts` checks that importing it loads none of the engine packages.
- **No runtime dependencies beyond `proper-lockfile`.** The wrapper ships in deployed configs.
- **Both adapters, both Payload versions.** Behavior goes into `test/int/payload.test.ts`, which runs on `db-postgres` (wrapper) and `db-vercel-postgres` (plugin), and CI runs it on Payload 3 and 4.

## Pull requests

- Add or update tests with every change. [TESTING.md](TESTING.md) describes the suites.
- Keep the docs in step: the [README](README.md) for anything user-facing, `docs/` for details, and the [CHANGELOG](CHANGELOG.md).
- Pull requests from branches in this repository merge themselves (squash) once every CI check passes; open one as a draft to hold it. Pull requests from forks are merged by a maintainer.

Releases are tagged from `main`; see [RELEASING.md](RELEASING.md).

Found a security issue? Report it privately; see [SECURITY.md](SECURITY.md).
