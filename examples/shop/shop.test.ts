/**
 * @description The shop on a real Postgres engine: orders take stock in the same transaction, a
 * refused order changes nothing, and concurrent orders never oversell.
 */

import { getPayload } from 'payload'
import type { Payload } from 'payload'
import { startPGlite } from 'payload-pglite/server'
import type { RunningPGlite } from 'payload-pglite/server'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { shopConfig } from './src/config.js'

describe('shop example', () => {
	let database: RunningPGlite
	let payload: Payload

	beforeAll(async () => {
		database = await startPGlite()
		payload = await getPayload({
			key: 'shop-example',
			// What `payload-pglite next dev` gives the app: DATABASE_URL stays whatever it was.
			config: await shopConfig({
				DATABASE_URL: 'postgres://shop@db.example.com/shop',
				PAYLOAD_PGLITE_URL: database.url,
			}),
		})
	})

	afterAll(async () => {
		await payload.destroy()
		await database.close()
	})

	/** @description Stocks a product, as an admin would; orders below are placed by the public. */
	const stock = async (data: { readonly name: string; readonly stock: number }) =>
		payload.create({ collection: 'products', data, overrideAccess: true })

	const stockOf = async (id: number | string): Promise<unknown> => {
		const product = await payload.findByID({ collection: 'products', id })
		return product.stock
	}

	test('an order takes stock in the same transaction', async () => {
		const mug = await stock({ name: 'Mug', stock: 5 })
		await payload.create({ collection: 'orders', data: { product: mug.id, quantity: 2 } })
		await expect(stockOf(mug.id)).resolves.toBe(3)
	})

	test('a refused order changes nothing', async () => {
		const poster = await stock({ name: 'Poster', stock: 1 })
		await expect(
			payload.create({ collection: 'orders', data: { product: poster.id, quantity: 2 } }),
		).rejects.toThrow('Only 1 left in stock.')
		await expect(stockOf(poster.id)).resolves.toBe(1)
		const orders = await payload.count({
			collection: 'orders',
			overrideAccess: true,
			where: { product: { equals: poster.id } },
		})
		expect(orders).toStrictEqual({ totalDocs: 0 })
	})

	test('concurrent orders never oversell', async () => {
		const tee = await stock({ name: 'Tee', stock: 3 })
		const attempts = Array.from({ length: 5 }, async () =>
			payload.create({ collection: 'orders', data: { product: tee.id, quantity: 1 } }),
		)
		const results = await Promise.allSettled(attempts)
		expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(3)
		await expect(stockOf(tee.id)).resolves.toBe(0)
	})
})
