/**
 * @description The node-postgres pool Payload's Postgres adapters create: recognised by shape,
 * drained before it is replaced, and taught to explain a wait for PGlite's single connection.
 */

/** @description Pg-pool's own message when a queued checkout outlives `connectionTimeoutMillis`. */
const QUEUED_WAIT_TIMEOUT = 'timeout exceeded when trying to connect'

type ConnectCallback = (error: Error | undefined, ...rest: readonly unknown[]) => void

/** @description The node-postgres pool surface this package relies on. */
export type LocalPool = {
	readonly totalCount: number
	readonly end: () => Promise<void>
	readonly on: (event: 'remove', listener: () => void) => unknown
	readonly off: (event: 'remove', listener: () => void) => unknown
	connect: (callback?: ConnectCallback) => Promise<unknown> | undefined
}

/**
 * @description Thrown, in place of pg-pool's queue timeout, when a database call waits longer than
 * the configured limit for the single PGlite connection. In development this almost always means
 * an operation is waiting on a connection its own caller holds: a nested Payload call that does
 * not pass `req` while a transaction is open.
 */
export class PGliteConnectionWaitError extends Error {
	public override readonly name = 'PGliteConnectionWaitError'
	public readonly timeoutMs: number

	public constructor(timeoutMs: number, cause: Error) {
		super(
			`A database call waited ${String(timeoutMs)} ms for PGlite's only connection. Another ` +
				'operation is holding it: usually a nested Payload call inside a hook or transaction ' +
				'that does not pass `req`, so it cannot join the transaction that owns the connection. ' +
				'Pass `req` to nested Local API calls.',
			{ cause },
		)
		this.timeoutMs = timeoutMs
	}
}

/**
 * @description Recognises the pool by shape rather than class: the adapter creates it from its own
 * pinned `pg`, a copy this package does not import, so `instanceof` would miss it whenever the
 * versions differ and leave the bridge's one connection held.
 */
export function isLocalPool(client: unknown): client is LocalPool {
	return (
		typeof client === 'object' &&
		client !== null &&
		'totalCount' in client &&
		typeof client.totalCount === 'number' &&
		'end' in client &&
		typeof client.end === 'function' &&
		'on' in client &&
		typeof client.on === 'function' &&
		'off' in client &&
		typeof client.off === 'function' &&
		'connect' in client &&
		typeof client.connect === 'function'
	)
}

/**
 * @description Ends the pool and waits until every socket has closed. pg-pool's `end` promise can
 * settle before idle sockets finish closing, so a reconnect racing it would be refused by the
 * bridge; waiting for each `remove` event closes that window. Safe on an empty pool.
 */
export async function drainPool(pool: LocalPool): Promise<void> {
	let remaining = pool.totalCount
	let removed: (() => void) | undefined
	const disconnected = new Promise<void>((resolve) => {
		if (remaining === 0) {
			resolve()
			return
		}
		removed = () => {
			remaining -= 1
			if (remaining === 0) {
				resolve()
			}
		}
		pool.on('remove', removed)
	})
	try {
		await pool.end()
		await disconnected
	} finally {
		if (removed !== undefined) {
			pool.off('remove', removed)
		}
	}
}

const explained = new WeakSet<LocalPool>()

function explain(error: Error | undefined, timeoutMs: number): Error | undefined {
	return error?.message === QUEUED_WAIT_TIMEOUT
		? new PGliteConnectionWaitError(timeoutMs, error)
		: error
}

/**
 * @description Replaces pg-pool's queue-timeout error with {@link PGliteConnectionWaitError} for every
 * checkout, in both of `connect`'s calling styles; `pool.query` checks out through `connect` too.
 * Idempotent: an adapter that keeps its pool across reconnects is instrumented once. Patches the
 * pool instance, the only seam pg-pool offers: it has no hook for queued waits, and the pool
 * belongs to the adapter.
 */
export function explainConnectionWaits(pool: LocalPool, timeoutMs: number): void {
	if (explained.has(pool)) {
		return
	}
	const connect = pool.connect.bind(pool)
	pool.connect = async (callback) => {
		if (callback !== undefined) {
			// Callback style: pg-pool reports through the callback and its return value is unused.
			return connect((error, ...rest) => {
				callback(explain(error, timeoutMs), ...rest)
			})
		}
		try {
			return await connect()
		} catch (error) {
			throw error instanceof Error ? (explain(error, timeoutMs) ?? error) : error
		}
	}
	explained.add(pool)
}
