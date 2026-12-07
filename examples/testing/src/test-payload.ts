/**
 * @description A Payload for one test file: a fresh in-memory PGlite, the app's collections on
 * Payload's own Postgres adapter, a `reset` that empties every table between runs, and a `stop`
 * that tears both down in order. Copy this into your test helpers.
 */

import { postgresAdapter } from '@payloadcms/db-postgres'
import { buildConfig, getPayload } from 'payload'
import type { CollectionConfig, Payload } from 'payload'
import { withPGlite } from 'payload-pglite'
import { startPGlite } from 'payload-pglite/server'
import type { RunningPGlite } from 'payload-pglite/server'

/** @description What a test file needs: Payload, its database, and how to reset and stop them. */
export type TestPayload = {
	readonly payload: Payload
	/** @description The database itself: `query` and `exec` run SQL without a connection. */
	readonly database: RunningPGlite
	/** @description Empties every table, as a wiped database would be, without restarting Payload. */
	readonly reset: () => Promise<void>
	readonly stop: () => Promise<void>
}

/** @description Truncates every table but the migration log, restarting their ids. */
const RESET = `DO $$ DECLARE tables text; BEGIN
	SELECT string_agg(format('%I.%I', schemaname, tablename), ', ') INTO tables
	FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'payload_migrations';
	IF tables IS NOT NULL THEN EXECUTE 'TRUNCATE ' || tables || ' RESTART IDENTITY CASCADE'; END IF;
END $$`

type TestPayloadOptions = {
	/** @description A fresh array per call: `buildConfig` adds its own collections to it. */
	readonly collections: () => CollectionConfig[]
	/** @description Fail a call that waits this long for the connection. Short in tests. */
	readonly connectionTimeoutMs?: number
}

/** @description Starts a database and a Payload on it. Call `stop` in `afterAll`. */
export async function startTestPayload(options: TestPayloadOptions): Promise<TestPayload> {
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
		database,
		reset: async () => database.exec(RESET),
		stop: async () => {
			// Payload first, so its pool hands the single connection back before the database closes.
			await payload.destroy()
			await database.close()
		},
	}
}
