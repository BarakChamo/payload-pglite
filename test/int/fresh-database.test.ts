/**
 * @description Every new PGlite database gets Payload's schema, even when this process already
 * pushed the same schema to another one: the case a test that starts over runs into.
 */

import { buildConfig, getPayload } from 'payload'
import type { DatabaseAdapterObj } from 'payload'
import { describe, expect, test } from 'vitest'

import { pglitePlugin, withPGlite } from '../../src/index.js'
import { startPGlite } from '../../src/server.js'
import { adapters, collections, WAIT_TIMEOUT_MS } from '../helpers/contract.js'

type Form = 'wrapper' | 'plugin'

/** @description Boots Payload on a new in-memory database, writes one document, and tears down. */
async function writeToFreshDatabase(form: Form, adapter: () => DatabaseAdapterObj, note: string) {
	const database = await startPGlite()
	const options = { url: database.url, connectionTimeoutMs: WAIT_TIMEOUT_MS }
	const config = await buildConfig({
		secret: 'payload-pglite-contract',
		telemetry: false,
		collections: collections(),
		db: form === 'wrapper' ? withPGlite(adapter(), options) : adapter(),
		plugins: form === 'plugin' ? [pglitePlugin(options)] : [],
	})
	const payload = await getPayload({ key: `fresh-${crypto.randomUUID()}`, config })
	try {
		return await payload.create({ collection: 'audits', data: { note } })
	} finally {
		await payload.destroy()
		await database.close()
	}
}

describe.each(adapters)('$name through the $form', ({ form, adapter }) => {
	// @lat: [[tests#Payload end to end#Every fresh database gets its schema]]
	test('should push the schema to every new database without PAYLOAD_FORCE_DRIZZLE_PUSH', async () => {
		// Given: the setting is not used
		expect(process.env['PAYLOAD_FORCE_DRIZZLE_PUSH']).toBeUndefined()
		// When: two fresh databases with the same schema start one after the other in this process
		const first = await writeToFreshDatabase(form, adapter, 'first')
		const second = await writeToFreshDatabase(form, adapter, 'second')
		// Then: both had their tables, and the setting was left as it was
		expect([first.note, second.note]).toStrictEqual(['first', 'second'])
		expect(process.env['PAYLOAD_FORCE_DRIZZLE_PUSH']).toBeUndefined()
	})
})
