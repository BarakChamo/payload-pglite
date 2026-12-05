# Migrations

Payload's Postgres adapters keep the database schema in step with your config in one of two ways, and both work on PGlite exactly as they do on Postgres, because it is the same adapter running the same SQL.

## Push (the default in development)

With `push` left on, the adapter compares your config to the database on start and applies the difference. Edit a collection, save, and the dev server's next reload updates the PGlite schema. This is the fastest loop while a schema is in flux. It is what `payload-pglite next dev` does out of the box.

Push may prompt before a change that loses data (dropping a column, say). Answer in the terminal, or delete the data directory to start from scratch.

## Migration files

Production databases change through migrations: files generated from your config, reviewed, committed and run on deploy. Generate and test them against PGlite, the same engine production runs:

```bash
npx payload-pglite payload migrate:create add-summary   # writes src/migrations/<timestamp>_add_summary.ts
npx payload-pglite payload migrate                       # applies pending migrations
npx payload-pglite payload migrate:status
npx payload-pglite payload migrate:down                  # rolls back the last batch
```

Each command starts the checkout's database, runs the Payload CLI against it, and closes it. Every Payload migration command works this way, including `migrate:fresh` and `migrate:refresh`.

A typical change:

1. Edit your collections.
2. `payload-pglite payload migrate:create <name>`: Payload diffs your config against the last migration's snapshot and writes the difference.
3. Review the SQL in the new file.
4. `payload-pglite payload migrate`: apply it to your PGlite database and check the app.
5. Commit the migration; deploy runs it against production (`prodMigrations` or `payload migrate` in your deploy step).

`migrate:create --skip-empty` writes nothing when there is no difference. In CI, run it and fail if it wrote a file (for example with `git status --porcelain`) to check that every schema change has a migration.

## Push and migrations together

A database that push has changed doesn't match any migration, so `migrate` on it would try to create tables that already exist. Keep the two apart:

- **Push for everyday development, migrations for releases.** `migrate:create` diffs your config against the last migration's snapshot, not against the database, so pushing doesn't change what it generates. To test your migrations from scratch, point `PAYLOAD_PGLITE_DATA_DIR` at a fresh directory: `PAYLOAD_PGLITE_DATA_DIR=.cache/pglite-migrations payload-pglite payload migrate`.
- **Or migrations only.** Set `push: false` on the adapter, as the [migrations example](../examples/migrations) does, and run `migrate` whenever you pull new migrations.

## Generated files and `verbatimModuleSyntax`

Payload 4 (beta) generates migrations that import types as values:

```ts
import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'
```

The Payload CLI loads migrations through tsx, which drops those type-only names unless your `tsconfig.json` sets `verbatimModuleSyntax: true`. With it set, running the migration fails with `does not provide an export named 'MigrateDownArgs'`. Either leave `verbatimModuleSyntax` off for the app that runs migrations (Payload's app templates don't set it), or change the generated line to `import { sql, type MigrateDownArgs, type MigrateUpArgs } from …` (your linter's type-import autofix does this).

## Migrations in tests

To test with the schema production will have, run your migrations instead of pushing:

```ts
const config = await buildConfig({
	db: withPGlite(postgresAdapter({ pool: {}, push: false, migrationDir }), { url: database.url }),
	// ...
})
const payload = await getPayload({ config })
await payload.db.migrate()
```

This loads the migration files in-process, through your test runner, so the `verbatimModuleSyntax` note above applies to your runner's TypeScript settings too.
