/**
 * @description How to test Payload code on a real Postgres engine with Vitest: one in-memory
 * database per test file, transactions that roll back for real, and the mistake PGlite catches that
 * a production pool would hide.
 */

import type { CollectionConfig, Payload } from 'payload'
import { PGliteConnectionWaitError } from 'payload-pglite'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { Comments, ModerationLog } from './src/collections.js'
import { startTestPayload } from './src/test-payload.js'
import type { TestPayload } from './src/test-payload.js'

/**
 * @description An error and its causes: Payload wraps database errors, and the cause is what to
 * check.
 */
function causesOf(error: unknown): unknown[] {
	const causes: unknown[] = []
	for (let current = error; current instanceof Error; current = current.cause) {
		causes.push(current)
	}
	return causes
}

/**
 * @description Opens a transaction and returns the partial `req` that carries it, which Payload 3
 * and 4 both accept in the Local API, and a way to roll it back.
 */
async function openTransaction(payload: Payload) {
	const transactionID = await payload.db.beginTransaction()
	if (transactionID === null) {
		throw new Error('The adapter opened no transaction.')
	}
	return {
		req: { transactionID },
		rollBack: async () => payload.db.rollbackTransaction(transactionID),
	}
}

describe('comment moderation', () => {
	let app: TestPayload

	beforeAll(async () => {
		app = await startTestPayload({ collections: () => [Comments, ModerationLog] })
	})

	afterAll(async () => {
		await app.stop()
	})

	test('a clean comment is visible', async () => {
		const comment = await app.payload.create({
			collection: 'comments',
			data: { body: 'Great post!' },
		})
		expect(comment.status).toBe('visible')
	})

	test('a comment with a blocked word is flagged, and the reason is logged', async () => {
		const comment = await app.payload.create({
			collection: 'comments',
			data: { body: 'Cheap SPAM here' },
		})
		expect(comment.status).toBe('flagged')
		const log = await app.payload.find({ collection: 'moderation-log', overrideAccess: true })
		expect(log.docs).toMatchObject([{ reason: 'blocked word "spam"' }])
	})

	test('a rolled-back transaction leaves nothing behind', async () => {
		const { req, rollBack } = await openTransaction(app.payload)
		await app.payload.create({ collection: 'comments', data: { body: 'scam' }, req })
		await rollBack()
		const flagged = await app.payload.count({
			collection: 'comments',
			where: { body: { equals: 'scam' } },
		})
		expect(flagged.totalDocs).toBe(0)
	})
})

/** @description An idempotent seed: it creates the welcome comment only if it is missing. */
async function seed(payload: Payload) {
	const existing = await payload.count({
		collection: 'comments',
		where: { body: { equals: 'Welcome!' } },
	})
	if (existing.totalDocs === 0) {
		await payload.create({ collection: 'comments', data: { body: 'Welcome!' } })
	}
}

describe('a seed that runs again after a wipe', () => {
	let app: TestPayload

	beforeAll(async () => {
		app = await startTestPayload({ collections: () => [Comments, ModerationLog] })
	})

	afterAll(async () => {
		await app.stop()
	})

	test('seeds once, skips the second run, and seeds again after a wipe', async () => {
		await seed(app.payload)
		await seed(app.payload)
		await expect(app.payload.count({ collection: 'comments' })).resolves.toStrictEqual({
			totalDocs: 1,
		})

		await app.reset()
		await expect(app.payload.count({ collection: 'comments' })).resolves.toStrictEqual({
			totalDocs: 0,
		})

		await seed(app.payload)
		const { rows } = await app.database.query<{ id: number; body: string }>(
			'SELECT id, body FROM comments',
		)
		expect(rows).toStrictEqual([{ id: 1, body: 'Welcome!' }])
	})
})

describe('a hook that forgets req', () => {
	/** @description The same moderation, written with the common mistake: no `req` on the nested call. */
	const ForgetfulComments: CollectionConfig = {
		...Comments,
		slug: 'comments',
		hooks: {
			beforeChange: [
				async ({ data, req }) => {
					// Missing `req`: this call cannot join the transaction that holds the connection.
					await req.payload.find({ collection: 'moderation-log', overrideAccess: true })
					return data
				},
			],
		},
	}
	let app: TestPayload

	beforeAll(async () => {
		app = await startTestPayload({
			collections: () => [ForgetfulComments, ModerationLog],
			connectionTimeoutMs: 1000,
		})
	})

	afterAll(async () => {
		await app.stop()
	})

	test('fails fast with an error that names the mistake, instead of hanging', async () => {
		const attempt = app.payload.create({ collection: 'comments', data: { body: 'Hello' } })
		const error: unknown = await attempt.catch((error_: unknown) => error_)
		const wait = causesOf(error).find((cause) => cause instanceof PGliteConnectionWaitError)
		expect(wait).toBeInstanceOf(PGliteConnectionWaitError)
		expect(String(wait)).toContain('Pass `req` to nested Local API calls.')
	})
})
