/**
 * @description The docs site's config, for Vercel: `vercelPostgresAdapter` reads the Neon/Vercel
 * Postgres URL in production, and `pglitePlugin` points it at PGlite in development. Without
 * `PAYLOAD_PGLITE_URL` the plugin does nothing, so the deployed config is the one Payload
 * documents.
 */

import { vercelPostgresAdapter } from '@payloadcms/db-vercel-postgres'
import { buildConfig } from 'payload'
import { pglitePlugin } from 'payload-pglite'

import { Editors, Pages } from './collections.js'

/** @description The variables the config reads. */
export type DocsEnvironment = {
	readonly POSTGRES_URL?: string | undefined
	readonly PAYLOAD_PGLITE_URL?: string | undefined
	readonly PAYLOAD_SECRET?: string | undefined
}

export const docsConfig = async (env: DocsEnvironment) =>
	buildConfig({
		admin: { user: Editors.slug },
		collections: [Editors, Pages],
		db: vercelPostgresAdapter({ pool: { connectionString: env.POSTGRES_URL } }),
		plugins: [pglitePlugin({ url: env.PAYLOAD_PGLITE_URL })],
		secret: env.PAYLOAD_SECRET ?? 'docs-example-secret',
		telemetry: false,
	})
