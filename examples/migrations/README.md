# Migrations through the Payload CLI

Generate, apply and evolve Payload migrations against PGlite, exactly as you will run them in production. The config sets `push: false`, so the schema changes only through migration files.

| File                                             | What it shows                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------------ |
| [`src/config.ts`](src/config.ts)                 | `withPGlite(postgresAdapter({ push: false, migrationDir }), { url })`    |
| [`src/payload.config.ts`](src/payload.config.ts) | The file the Payload CLI loads                                           |
| [`src/collections.ts`](src/collections.ts)       | Articles, and the next release's articles with a new field               |
| [`tsconfig.json`](tsconfig.json)                 | Without `verbatimModuleSyntax`, so the CLI can load generated migrations |
| [`migrations.test.ts`](migrations.test.ts)       | The whole workflow, through the real CLI                                 |

## The workflow

```bash
# 1. Generate the first migration from the config, and apply it
payload-pglite payload migrate:create initial
payload-pglite payload migrate

# 2. Change the schema (here: add `summary`), then generate and apply only the difference
payload-pglite payload migrate:create add-summary
payload-pglite payload migrate

# 3. Nothing left to generate
payload-pglite payload migrate:create check --skip-empty
```

Commit `src/migrations/`. In production, run `payload migrate` in your deploy step, or set the adapter's `prodMigrations`.

## What the tests prove

The test copies this example into a scratch folder and runs each step above as a developer would: the Payload CLI under the `payload-pglite` command, with `PAYLOAD_CONFIG_PATH=src/payload.config.ts`.

- The first migration is generated and applied.
- After the schema change, the new migration adds the `summary` column, and applies.
- `--skip-empty` writes nothing once the migrations match the config.
- A Payload started on the migrated database, with `push: false`, reads and writes the new schema.

See [Migrations](../../docs/migrations.md) for push vs migrations and the `verbatimModuleSyntax` note.
