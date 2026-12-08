/**
 * @description Pins how the lib recognises, drains and explains node-postgres pools, using pg-pool's
 * real queue with a client that connects without a server.
 */

import { Client, Pool } from 'pg'
import { describe, expect, test } from 'vitest'

import {
	drainPool,
	explainConnectionWaits,
	isLocalPool,
	PGliteConnectionWaitError,
} from '../../src/pool.js'

/**
 * @description A pg client stand-in: connects and ends at once without a server, so the pool's own
 * queueing and timeout logic runs for real. pg-pool calls both with node-style callbacks that
 * expect no error argument on success.
 */
class InstantClient extends Client {
	// Pg-pool keeps a released client idle only while it reports itself queryable and not ending.
	public _queryable = true
	public _ending = false

	public override connect(): Promise<Client>
	public override connect(
		callback: ((error: Error) => void) | ((error: null, client: Client) => void),
	): void
	public override connect(
		callback?: ((error: Error) => void) | ((error: null, client: Client) => void),
	): Promise<Client> | undefined {
		if (callback === undefined) {
			return Promise.resolve(this)
		}
		setImmediate(() => {
			Reflect.apply(callback, undefined, [null, this])
		})
		return undefined
	}

	public override end(): Promise<void>
	public override end(callback: (error: Error) => void): void
	public override end(callback?: (error: Error) => void): Promise<void> | undefined {
		Object.assign(this, { _ending: true })
		if (callback === undefined) {
			return Promise.resolve()
		}
		setImmediate(() => {
			Reflect.apply(callback, undefined, [])
		})
		return undefined
	}
}

function instantPool(timeoutMs: number) {
	return new Pool({ Client: InstantClient, max: 1, connectionTimeoutMillis: timeoutMs })
}

describe('isLocalPool', () => {
	test('should recognise a node-postgres pool from any pg copy by its shape', () => {
		// Given: a real pg Pool, which is what both Payload Postgres adapters create locally
		const pool = new Pool({ max: 1 })
		// When / Then: it is recognised without an instanceof check
		expect(isLocalPool(pool)).toBe(true)
	})

	test('should not mistake a single client or a partial object for a pool', () => {
		// Given: a pg Client, which has connect/end/on but no pool accounting, and a bare object
		const client = new Client()
		// When / Then: neither is treated as a pool to drain
		expect(isLocalPool(client)).toBe(false)
		expect(isLocalPool({ totalCount: 0, end: async () => {} })).toBe(false)
		expect(isLocalPool(undefined)).toBe(false)
	})
})

describe('drainPool', () => {
	// @lat: [[tests#Adapter fit#Waits for every socket when draining]]
	test('should wait until every pooled socket is removed, not just for end to settle', async () => {
		// Given: a pool holding one idle connection
		const pool = instantPool(1000)
		const client = await pool.connect()
		client.release()
		const events: string[] = []
		pool.on('remove', () => {
			events.push('remove')
		})
		// When: the pool is drained
		await drainPool(pool)
		// Then: the socket's removal happened before drainPool resolved, and the pool is empty
		expect(events).toStrictEqual(['remove'])
		expect(pool.totalCount).toBe(0)
	})

	test('should resolve at once for a pool that never connected', async () => {
		// Given: an unused pool
		const pool = instantPool(1000)
		// When / Then: draining it completes without waiting for events that never come
		await expect(drainPool(pool)).resolves.toBeUndefined()
	})
})

describe('explainConnectionWaits', () => {
	// @lat: [[tests#Adapter fit#Explains a wait for the single connection]]
	test('should explain a promise-style checkout that times out waiting for the single connection', async () => {
		// Given: an instrumented one-connection pool whose connection is checked out
		const pool = instantPool(30)
		explainConnectionWaits(pool, 30)
		const held = await pool.connect()
		// When: a second caller waits for it longer than the timeout
		const waiting = pool.connect()
		// Then: the wait fails with the named error, its message naming `req`, and the original cause
		await expect(waiting).rejects.toBeInstanceOf(PGliteConnectionWaitError)
		await expect(waiting).rejects.toThrow(
			"A database call waited 30 ms for PGlite's only connection",
		)
		await expect(waiting).rejects.toMatchObject({
			timeoutMs: 30,
			cause: { message: 'timeout exceeded when trying to connect' },
		})
		held.release()
		await pool.end()
	})

	test('should explain the timeout for pool.query, which checks out through the callback style', async () => {
		// Given: an instrumented pool whose only connection is held
		const pool = instantPool(30)
		explainConnectionWaits(pool, 30)
		const held = await pool.connect()
		// When: a query is issued without access to that connection
		const query = pool.query('select 1')
		// Then: it fails with the explanation instead of pg-pool's bare timeout
		await expect(query).rejects.toBeInstanceOf(PGliteConnectionWaitError)
		held.release()
		await pool.end()
	})

	test('should pass every other connection error through unchanged', async () => {
		// Given: an instrumented pool that has been ended
		const pool = instantPool(30)
		explainConnectionWaits(pool, 30)
		await pool.end()
		// When: a caller tries to check out
		// Then: pg-pool's own error reaches the caller as it was
		await expect(pool.connect()).rejects.toThrow('Cannot use a pool after calling end on the pool')
	})

	test('should instrument a pool once, however often an adapter reconnects with it', async () => {
		// Given: a pool instrumented twice, as db-postgres keeps its pool across hot reloads
		const pool = instantPool(30)
		explainConnectionWaits(pool, 30)
		explainConnectionWaits(pool, 30)
		const held = await pool.connect()
		// When: a checkout times out
		const waiting = pool.connect()
		// Then: the explanation wraps pg-pool's error directly, not another explanation
		await expect(waiting).rejects.toMatchObject({
			cause: { message: 'timeout exceeded when trying to connect' },
		})
		held.release()
		await pool.end()
	})
})
