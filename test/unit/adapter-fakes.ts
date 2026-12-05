/**
 * @description Stand-ins for the adapter unit tests: a recording pg-pool and an initialised Postgres
 * adapter that records connects and destroys.
 */

import type { BaseDatabaseAdapter, DatabaseAdapterObj, Payload } from 'payload'

export const URL = 'postgresql://postgres:postgres@127.0.0.1:54321/postgres?sslmode=disable'

/**
 * @description A pool stand-in with pg-pool's surface; `end` settles before the `remove` event for
 * each client, as pg-pool's does.
 */
class RecordingPool {
	public totalCount = 1
	public ended = false
	public checkouts = 0
	readonly #removeListeners = new Set<() => void>()

	public async connect() {
		this.checkouts += 1
		return {}
	}

	public on(_event: 'remove', listener: () => void) {
		this.#removeListeners.add(listener)
		return this
	}

	public off(_event: 'remove', listener: () => void) {
		this.#removeListeners.delete(listener)
		return this
	}

	public async end() {
		this.ended = true
		const count = this.totalCount
		this.totalCount = 0
		setImmediate(() => {
			for (let index = 0; index < count; index += 1) {
				for (const listener of this.#removeListeners) {
					listener()
				}
			}
		})
	}
}

export type Fake = BaseDatabaseAdapter & {
	poolOptions?: Record<string, unknown>
	readReplicaOptions?: readonly string[] | undefined
	forceUseVercelPostgres?: boolean
	drizzle?: { $client: unknown } | undefined
	pool?: unknown
	connects: number
	destroys: number
}

/**
 * @description An initialised adapter stand-in. `keepsPool` mimics db-postgres (one pool reused
 * across connects); otherwise each connect builds a new pool, as the Vercel adapter does.
 */
export function fakeAdapter({
	keepsPool = false,
	overrides = {},
}: {
	readonly keepsPool?: boolean
	readonly overrides?: { readonly [Key in keyof Fake]?: Fake[Key] | undefined }
} = {}) {
	const pools: RecordingPool[] = []
	const adapter: DatabaseAdapterObj = {
		name: 'postgres',
		defaultIDType: 'number',
		init: () => {
			const db = {
				name: 'postgres',
				poolOptions: { connectionString: 'postgres://user@db.example.invalid/app', ssl: false },
				readReplicaOptions: ['postgres://replica.example.invalid/app'],
				findDocumentLocks: async () => ({ docs: [] }),
				connects: 0,
				destroys: 0,
				async connect(this: Fake) {
					this.connects += 1
					if (keepsPool && this.pool !== undefined) {
						this.drizzle = { $client: this.pool }
						return
					}
					const pool = new RecordingPool()
					pools.push(pool)
					if (keepsPool) {
						this.pool = pool
					}
					this.drizzle = { $client: pool }
				},
				async destroy(this: Fake) {
					this.destroys += 1
					this.drizzle = undefined
				},
				...overrides,
			}
			return db as Fake
		},
	}
	return { adapter, pools }
}

export function initialise(adapter: DatabaseAdapterObj): Fake {
	// The stand-in ignores Payload; the wrapper only forwards it.
	const db: Partial<Fake> = adapter.init({ payload: {} as Payload })
	return db as Fake
}
