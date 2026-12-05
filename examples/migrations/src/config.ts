/**
 * @description A config for migration-driven schema changes: `push: false`, as in production, so
 * the schema only changes through migration files. Generate and run them against PGlite with the
 * `payload-pglite` command; deploy runs the same files against production.
 */

import { postgresAdapter } from '@payloadcms/db-postgres'
import { buildConfig } from 'payload'
import type { CollectionConfig } from 'payload'
import { withPGlite } from 'payload-pglite'

type MigrationsEnvironment = {
	readonly DATABASE_URL?: string | undefined
	readonly PAYLOAD_PGLITE_URL?: string | undefined
}

type Options = {
	readonly collections: readonly CollectionConfig[]
	readonly migrationDir: string
}

export const migrationsConfig = async (env: MigrationsEnvironment, options: Options) =>
	buildConfig({
		collections: [...options.collections],
		db: withPGlite(
			postgresAdapter({
				pool: { connectionString: env.DATABASE_URL },
				migrationDir: options.migrationDir,
				// The schema changes only through migrations, in development as in production.
				push: false,
			}),
			{ url: env.PAYLOAD_PGLITE_URL },
		),
		secret: 'migrations-example-secret',
		telemetry: false,
	})
