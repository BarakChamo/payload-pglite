/**
 * @description Real PostgreSQL for Payload development, tests and CI, from an embedded PGlite. This
 * entry fits Payload's own Postgres adapters to it and imports no PGlite code, so it is safe in a
 * deployed config: without a PGlite URL everything passes through. The engine lives in
 * `payload-pglite/server` and the `payload-pglite` command.
 *
 * @example
 * 	import { postgresAdapter } from '@payloadcms/db-postgres'
 * 	import { withPGlite } from 'payload-pglite'
 *
 * 	export default buildConfig({
 * 		db: withPGlite(postgresAdapter({ pool: { connectionString: process.env.DATABASE_URL } }), {
 * 			url: process.env.PAYLOAD_PGLITE_URL,
 * 		}),
 * 	})
 */

export { withPGlite } from './adapter.js'
export type { PGliteOptions } from './options.js'
export { PGLITE_PLUGIN_SLUG, pglitePlugin } from './plugin.js'
export { PGliteConnectionWaitError } from './pool.js'
