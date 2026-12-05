/**
 * @description The shop's Payload config, built from the environment it runs in. The same function
 * serves production (a Postgres URL in `DATABASE_URL`) and development (the `payload-pglite`
 * command also sets `PAYLOAD_PGLITE_URL`), so there is one config and one code path.
 */

import { postgresAdapter } from '@payloadcms/db-postgres'
import { buildConfig } from 'payload'
import { withPGlite } from 'payload-pglite'

import { Orders, Products } from './collections.js'

/** @description The variables the config reads. */
export type ShopEnvironment = {
	readonly DATABASE_URL?: string | undefined
	readonly PAYLOAD_PGLITE_URL?: string | undefined
	readonly PAYLOAD_SECRET?: string | undefined
}

export const shopConfig = async (env: ShopEnvironment) =>
	buildConfig({
		collections: [Products, Orders],
		// Production: Payload's adapter as shipped. Development: the same adapter, fitted to PGlite.
		db: withPGlite(postgresAdapter({ pool: { connectionString: env.DATABASE_URL } }), {
			url: env.PAYLOAD_PGLITE_URL,
		}),
		secret: env.PAYLOAD_SECRET ?? 'shop-example-secret',
		telemetry: false,
	})
