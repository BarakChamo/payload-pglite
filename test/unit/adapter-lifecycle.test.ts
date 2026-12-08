/**
 * @description How withPGlite keeps PGlite's single connection free across reconnects and destroy,
 * for adapters that build a pool per connect and for those that keep one.
 */

import { describe, expect, test } from 'vitest'

import { withPGlite } from '../../src/adapter.js'
import { fakeAdapter, initialise, URL } from './adapter-fakes.js'

describe('withPGlite connection lifecycle', () => {
	// @lat: [[tests#Adapter fit#Drains the previous pool before a reconnect]]
	test('should drain the previous pool before an adapter that builds a new one per connect reconnects', async () => {
		// Given: a Vercel-style adapter that has connected once
		const { adapter, pools } = fakeAdapter()
		const db = initialise(withPGlite(adapter, { url: URL }))
		await db.connect?.()
		// When: it reconnects, as Payload does on hot reload
		await db.connect?.({ hotReload: true })
		// Then: the first pool released its connection before the second was created
		expect(pools).toHaveLength(2)
		expect(pools[0]?.ended).toBe(true)
		expect(pools[1]?.ended).toBe(false)
		expect(db.connects).toBe(2)
	})

	test('should keep the pool of an adapter that reuses it across connects', async () => {
		// Given: a db-postgres-style adapter that keeps one pool
		const { adapter, pools } = fakeAdapter({ keepsPool: true })
		const db = initialise(withPGlite(adapter, { url: URL }))
		await db.connect?.()
		// When: it reconnects
		await db.connect?.({ hotReload: true })
		// Then: the same pool is still open; ending it would break the adapter
		expect(pools).toHaveLength(1)
		expect(pools[0]?.ended).toBe(false)
	})

	// @lat: [[tests#Adapter fit#Destroy drains and forgets a kept pool]]
	test('should drain the pool on destroy and forget a kept pool so the next connect opens a fresh one', async () => {
		// Given: a db-postgres-style adapter that has connected
		const { adapter, pools } = fakeAdapter({ keepsPool: true })
		const db = initialise(withPGlite(adapter, { url: URL }))
		await db.connect?.()
		// When: Payload destroys it and later connects again
		await db.destroy?.()
		await db.connect?.()
		// Then: the first pool released the bridge, the adapter's destroy ran, and a new pool serves
		expect(pools[0]?.ended).toBe(true)
		expect(db.destroys).toBe(1)
		expect(pools).toHaveLength(2)
		expect(db.pool).toBe(pools[1])
	})

	test('should explain connection waits on every pool it connects', async () => {
		// Given: an adapter wrapped for PGlite
		const { adapter, pools } = fakeAdapter()
		const db = initialise(withPGlite(adapter, { url: URL }))
		// When: it connects
		await db.connect?.()
		// Then: the pool's own connect is shadowed by the explaining wrapper, which still checks out
		expect(pools.map((pool) => Object.hasOwn(pool, 'connect'))).toStrictEqual([true])
		await pools[0]?.connect()
		expect(pools[0]?.checkouts).toBe(1)
	})
})
