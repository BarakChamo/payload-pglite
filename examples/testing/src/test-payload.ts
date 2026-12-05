/**
 * @description A Payload for one test file: a fresh in-memory PGlite, the app's collections on
 * Payload's own Postgres adapter, and a `stop` that tears both down in order. Copy this into your
 * test helpers.
 */

import { postgresAdapter } from '@payloadcms/db-postgres'
import { buildConfig, getPayload } from 'payload'
import type { CollectionConfig, Payload } from 'payload'
import { withPGlite } from 'payload-pglite'
import { startPGlite } from 'payload-pglite/server'

/** @description What a test file needs: the Payload instance and how to stop it. */
export type TestPayload = {
	readonly payload: Payload
	readonly stop: () => Promise<void>
}

type TestPayloadOptions = {
	/** @description A fresh array per call: `buildConfig` adds its own collections to it. */
	readonly collections: () => CollectionConfig[]
	/** @description Fail a call that waits this long for the connection. Short in tests. */
	readonly connectionTimeoutMs?: number
}

/** @description Starts a database and a Payload on it. Call `stop` in `afterAll`. */
export async function startTestPayload(options: TestPayloadOptions): Promise<TestPayload> {
	// Payload's Postgres adapters skip pushing a schema identical to the last one they pushed in this
	// process. Every database here starts empty, so it must always be pushed.
	process.env['PAYLOAD_FORCE_DRIZZLE_PUSH'] = 'true'
	const database = await startPGlite()
	const config = await buildConfig({
		collections: options.collections(),
		// The deployed adapter, configured as in production; the wrapper points it at PGlite.
		db: withPGlite(postgresAdapter({ pool: { connectionString: process.env['DATABASE_URL'] } }), {
			url: database.url,
			connectionTimeoutMs: options.connectionTimeoutMs ?? 5000,
		}),
		secret: 'test-secret',
		telemetry: false,
	})
	// A unique key: getPayload caches one instance per key, and each file wants its own.
	const payload = await getPayload({ key: `test-${crypto.randomUUID()}`, config })
	return {
		payload,
		stop: async () => {
			// Payload first, so its pool hands the single connection back before the database closes.
			await payload.destroy()
			await database.close()
		},
	}
}
