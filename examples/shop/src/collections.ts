/**
 * @description A small shop: products with stock, and orders that take stock in the same
 * transaction. The order hook passes `req` to every nested call, so on PGlite's single connection
 * (and on a production pool) the stock change commits or rolls back with the order.
 */

import { APIError } from 'payload'
import type { CollectionBeforeChangeHook, CollectionConfig } from 'payload'

type Order = {
	readonly id: number | string
	readonly product: number | string
	readonly quantity: number
}

/** @description Takes stock for a new order, or refuses it. Runs inside the order's transaction. */
const takeStock: CollectionBeforeChangeHook<Order> = async ({ data, operation, req }) => {
	if (operation !== 'create' || data.product === undefined || data.quantity === undefined) {
		return data
	}
	// `req` makes these calls join the order's transaction instead of waiting for another connection.
	// Taking stock is the shop's own bookkeeping, so it runs with access control off.
	const product = await req.payload.findByID({
		collection: 'products',
		id: data.product,
		overrideAccess: true,
		req,
	})
	const stock = Number(product.stock)
	if (stock < data.quantity) {
		throw new APIError(`Only ${String(stock)} left in stock.`, 409)
	}
	await req.payload.update({
		collection: 'products',
		id: data.product,
		data: { stock: stock - data.quantity },
		overrideAccess: true,
		req,
	})
	return data
}

export const Products: CollectionConfig = {
	slug: 'products',
	admin: { useAsTitle: 'name' },
	// Anyone can browse; changing products takes a signed-in user (Payload's default).
	access: { read: () => true },
	fields: [
		{ name: 'name', type: 'text', required: true },
		{ name: 'stock', type: 'number', required: true, min: 0, defaultValue: 0 },
	],
}

export const Orders: CollectionConfig = {
	slug: 'orders',
	// Anyone can place an order; reading orders takes a signed-in user (Payload's default).
	access: { create: () => true },
	fields: [
		{ name: 'product', type: 'relationship', relationTo: 'products', required: true },
		{ name: 'quantity', type: 'number', required: true, min: 1 },
	],
	hooks: { beforeChange: [takeStock] },
}
