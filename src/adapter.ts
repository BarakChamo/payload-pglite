/**
 * @description Fits one of Payload's own Postgres adapters to an embedded PGlite: one connection, no
 * read replicas, the pool drained before it is replaced, and an explained connection wait. With no
 * PGlite URL the adapter is returned untouched, so one config serves development and deployments.
 */

import type { BaseDatabaseAdapter, DatabaseAdapterObj } from 'payload'

import { resolveOptions } from './options.js'
import type { PGliteOptions } from './options.js'
import { drainPool, explainConnectionWaits, isLocalPool } from './pool.js'
import { withFirstPushForced } from './push.js'

/** @description The Postgres adapter internals this wrapper reads and sets, all optional by shape. */
type PostgresInternals = {
	readonly name?: string
	readonly poolOptions?: Readonly<Record<string, unknown>>
	readonly readReplicaOptions?: unknown
	readonly forceUseVercelPostgres?: boolean
	readonly findDocumentLocks?: unknown
	readonly drizzle?: { readonly $client?: unknown } | undefined
	readonly pool?: unknown
}

type FittedAdapter = BaseDatabaseAdapter & PostgresInternals

/**
 * @description Refuses the adapter settings PGlite cannot serve, once Payload has initialised the
 * adapter and its options are known.
 */
function assertSupported(db: PostgresInternals): void {
	if (db.forceUseVercelPostgres === true) {
		throw new Error(
			'withPGlite: `forceUseVercelPostgres` sends queries through Neon’s WebSocket driver, which ' +
				'PGlite cannot serve. Leave it off while a PGlite URL is set.',
		)
	}
	if (typeof db.findDocumentLocks !== 'function') {
		throw new TypeError(
			'withPGlite: this Payload version reads document locks outside the request’s transaction, ' +
				'which blocks on PGlite’s single connection. Use Payload 3.94 or later.',
		)
	}
}

/**
 * @description Fits an initialised Postgres adapter to one PGlite connection: pool options, a
 * draining reconnect and destroy, and explained waits.
 */
function fitToPGlite<Db extends FittedAdapter>(
	db: Db,
	{ url, connectionTimeoutMs }: { readonly url: string; readonly connectionTimeoutMs: number },
): Db {
	const { connect, destroy } = db
	const fitted: Db & { pool?: unknown } = {
		...db,
		poolOptions: {
			...db.poolOptions,
			connectionString: url,
			max: 1,
			connectionTimeoutMillis: connectionTimeoutMs,
		},
		readReplicaOptions: undefined,
		connect: async (connectOptions) => {
			// The Vercel adapter builds a new pool on every connect; the old one must release the
			// Bridge's only connection first. db-postgres keeps its pool, so that one is left alone.
			const previous = fitted.drizzle?.$client
			if (isLocalPool(previous) && previous !== fitted.pool) {
				await drainPool(previous)
			}
			await withFirstPushForced(url, async () => {
				await connect?.call(fitted, connectOptions)
			})
			const current = fitted.drizzle?.$client
			if (isLocalPool(current)) {
				explainConnectionWaits(current, connectionTimeoutMs)
			}
		},
		destroy: async () => {
			const current = fitted.drizzle?.$client
			if (isLocalPool(current)) {
				await drainPool(current)
			}
			// Db-postgres reuses `pool` on its next connect; an ended pool cannot be reused.
			if (fitted.pool === current) {
				fitted.pool = undefined
			}
			await destroy?.call(fitted)
		},
	}
	return fitted
}

/**
 * @description Wraps `postgresAdapter(...)` or `vercelPostgresAdapter(...)` for an embedded PGlite.
 *
 * With `url` set, the adapter connects to that URL with one connection, ignores read replicas,
 * drains its pool before a reconnect replaces it and on destroy, and fails a call that waits longer
 * than `connectionTimeoutMs` with `PGliteConnectionWaitError`. Without `url`, returns `adapter`
 * itself.
 *
 * @example
 * 	db: withPGlite(postgresAdapter({ pool: { connectionString: process.env.DATABASE_URL } }), {
 * 		url: process.env.PAYLOAD_PGLITE_URL,
 * 	})
 *
 * @throws { TypeError } When `url` is set and the adapter is not a Payload Postgres adapter, or the
 *   options are invalid. When Payload initialises the adapter, it also throws for
 *   `forceUseVercelPostgres: true` and for Payload before 3.94.
 */
export function withPGlite<Adapter extends DatabaseAdapterObj>(
	adapter: Adapter,
	options: PGliteOptions = {},
): Adapter {
	const { url, connectionTimeoutMs } = resolveOptions('withPGlite', options)
	if (url === undefined) {
		return adapter
	}
	if (adapter.name !== 'postgres') {
		throw new TypeError(
			'withPGlite: expected a Payload Postgres adapter (@payloadcms/db-postgres or ' +
				`@payloadcms/db-vercel-postgres), received "${adapter.name ?? 'unnamed'}".`,
		)
	}
	return {
		...adapter,
		init: (args) => {
			const db: FittedAdapter = adapter.init(args)
			assertSupported(db)
			return fitToPGlite(db, { url, connectionTimeoutMs })
		},
	}
}
