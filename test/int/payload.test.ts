/**
 * @description The contract the lib promises Payload: with withPGlite, each of Payload's own Postgres
 * adapters runs a real Payload over a real PGlite with transactions, document locks, drafts, hot
 * reload and teardown intact. Every behavior runs against both adapters.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildConfig, getPayload } from 'payload'
import type { Payload } from 'payload'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { PGliteConnectionWaitError, pglitePlugin, withPGlite } from '../../src/index.js'
import { startPGlite } from '../../src/server.js'
import type { RunningPGlite } from '../../src/server.js'
import {
	adapters,
	collections,
	errorChain,
	openTransaction,
	rejection,
	rollBack,
	WAIT_TIMEOUT_MS,
} from '../helpers/contract.js'

/** @description Empties every table but the migration log, the pattern docs/testing.md shows. */
const WIPE = `DO $$ DECLARE tables text; BEGIN
	SELECT string_agg(format('%I.%I', schemaname, tablename), ', ') INTO tables
	FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'payload_migrations';
	IF tables IS NOT NULL THEN EXECUTE 'TRUNCATE ' || tables || ' RESTART IDENTITY CASCADE'; END IF;
END $$`

describe.each(adapters)('$name through the $form', ({ name, form, adapter }) => {
	let directory: string
	let database: RunningPGlite
	let payload: Payload
	/** @description Set once Payload has booted and cleared once a test destroyed it. */
	let running: boolean

	beforeAll(async () => {
		running = false
		directory = await mkdtemp(join(tmpdir(), 'payload-pglite-contract-'))
		database = await startPGlite({ dataDir: join(directory, 'database') })
		const options = { url: database.url, connectionTimeoutMs: WAIT_TIMEOUT_MS }
		const db = form === 'wrapper' ? withPGlite(adapter(), options) : adapter()
		const config = await buildConfig({
			secret: 'payload-pglite-contract',
			telemetry: false,
			collections: collections(),
			db,
			plugins: form === 'plugin' ? [pglitePlugin(options)] : [],
		})
		payload = await getPayload({ key: name, config })
		running = true
	})

	afterAll(async () => {
		if (running) {
			await payload.destroy()
		}
		await database.close()
		await rm(directory, { recursive: true, force: true })
	})

	test('should create and read documents with relationships, running nested hook calls in the request', async () => {
		// Given: a user
		const author = await payload.create({
			collection: 'users',
			data: { email: 'author@example.com', password: 'contract-password' },
		})
		// When: a post referencing them is created, and its hook records an audit through req
		const post = await payload.create({
			collection: 'posts',
			data: { title: 'first', author: author.id, _status: 'published' },
		})
		const found = await payload.findByID({ collection: 'posts', id: post.id, depth: 1 })
		// Then: the relationship populates and the nested write committed with the post
		expect(found).toMatchObject({ title: 'first', author: { email: 'author@example.com' } })
		await expect(
			payload.count({ collection: 'audits', where: { note: { equals: 'created first' } } }),
		).resolves.toStrictEqual({ totalDocs: 1 })
	})

	test('should serve concurrent requests over the single connection', async () => {
		// Given: twenty requests issued at once, each with its own transaction and nested write
		const titles = Array.from({ length: 20 }, (_, index) => `concurrent ${String(index)}`)
		// When: they all run
		const creates = titles.map(async (title) =>
			payload.create({ collection: 'posts', data: { title, _status: 'published' } }),
		)
		await Promise.all(creates)
		// Then: every post and every audit committed
		await expect(
			payload.count({ collection: 'posts', where: { title: { like: 'concurrent' } } }),
		).resolves.toStrictEqual({ totalDocs: 20 })
		await expect(
			payload.count({ collection: 'audits', where: { note: { like: 'created concurrent' } } }),
		).resolves.toStrictEqual({ totalDocs: 20 })
	})

	test('should roll back the whole operation when a hook fails after a nested write', async () => {
		// Given: a post whose afterChange hook writes an audit and then throws
		// When: it is created
		await expect(
			payload.create({ collection: 'posts', data: { title: 'rejected', _status: 'published' } }),
		).rejects.toThrow('rejected by hook')
		// Then: neither the post nor its audit survived
		await expect(
			payload.count({ collection: 'posts', where: { title: { equals: 'rejected' } } }),
		).resolves.toStrictEqual({ totalDocs: 0 })
		await expect(
			payload.count({ collection: 'audits', where: { note: { equals: 'created rejected' } } }),
		).resolves.toStrictEqual({ totalDocs: 0 })
	})

	test('should roll back an explicitly killed transaction', async () => {
		// Given: a request with an open transaction that wrote an audit
		const req = await openTransaction(payload)
		await payload.create({ collection: 'audits', data: { note: 'abandoned' }, req })
		// When: the transaction is rolled back
		await rollBack(payload, req)
		// Then: the write is gone
		await expect(
			payload.count({ collection: 'audits', where: { note: { equals: 'abandoned' } } }),
		).resolves.toStrictEqual({ totalDocs: 0 })
	})

	test('should enforce another user’s document lock and allow the edit once it is released', async () => {
		// Given: a post locked by its editor
		const editor = await payload.create({
			collection: 'users',
			data: { email: 'editor@example.com', password: 'contract-password' },
		})
		const other = await payload.create({
			collection: 'users',
			data: { email: 'other@example.com', password: 'contract-password' },
		})
		const post = await payload.create({
			collection: 'posts',
			data: { title: 'locked', _status: 'published' },
		})
		const lock = await payload.create({
			collection: 'payload-locked-documents',
			overrideAccess: true,
			data: {
				document: { relationTo: 'posts', value: post.id },
				user: { relationTo: 'users', value: editor.id },
			},
		})
		// When: another user edits it while locked, and again after the lock is released
		const blocked = payload.update({
			collection: 'posts',
			id: post.id,
			data: { title: 'edited while locked' },
			overrideLock: false,
			user: { ...other, collection: 'users' },
		})
		await expect(blocked).rejects.toThrow('currently locked by another user')
		await payload.delete({
			collection: 'payload-locked-documents',
			id: lock.id,
			overrideAccess: true,
		})
		const edited = await payload.update({
			collection: 'posts',
			id: post.id,
			data: { title: 'edited after unlock' },
			overrideLock: false,
			user: { ...other, collection: 'users' },
		})
		// Then: the lock was checked inside the update's transaction, then honored, then lifted
		expect(edited.title).toBe('edited after unlock')
	})

	test('should keep drafts and versions', async () => {
		// Given: a draft
		const draft = await payload.create({
			collection: 'posts',
			data: { title: 'draft title' },
			draft: true,
		})
		// When: it is published under a new title
		await payload.update({
			collection: 'posts',
			id: draft.id,
			data: { title: 'published title', _status: 'published' },
		})
		// Then: both versions exist and readers see the published one
		const versions = await payload.findVersions({
			collection: 'posts',
			where: { parent: { equals: draft.id } },
		})
		expect(versions.totalDocs).toBeGreaterThanOrEqual(2)
		await expect(payload.findByID({ collection: 'posts', id: draft.id })).resolves.toMatchObject({
			title: 'published title',
			_status: 'published',
		})
	})

	// @lat: [[tests#Payload end to end#Survives repeated hot reloads]]
	test('should keep serving after repeated hot reloads replace the connection', async () => {
		// Given: a running Payload and what it has stored
		const before = await payload.count({ collection: 'posts' })
		// When: the adapter reconnects twice, as a dev server's hot reload does
		await payload.db.connect?.({ hotReload: true })
		await payload.db.connect?.({ hotReload: true })
		// Then: queries still reach the same data through the single bridge connection
		await expect(payload.count({ collection: 'posts' })).resolves.toStrictEqual(before)
	})

	test('should let another client read and write while Payload is running', async () => {
		// Given: a running Payload with data, and a second client, as a seed script or psql would be
		const client = new Client({ connectionString: database.url })
		await client.connect()
		try {
			// When: both work at once
			const [counted] = await Promise.all([
				client.query<{ count: number }>('SELECT count(*)::int AS count FROM posts'),
				payload.create({ collection: 'audits', data: { note: 'beside a client' } }),
				client.query(
					"INSERT INTO audits (note, updated_at, created_at) VALUES ('from sql', now(), now())",
				),
			])
			// Then: each sees a consistent database, and Payload sees the client's write
			expect(counted.rows[0]?.count).toBeGreaterThan(0)
			await expect(
				payload.count({ collection: 'audits', where: { note: { equals: 'from sql' } } }),
			).resolves.toStrictEqual({ totalDocs: 1 })
		} finally {
			await client.end()
		}
	})

	test('should wipe the database in-process and reseed without restarting Payload', async () => {
		// Given: a Payload with data
		await expect(payload.count({ collection: 'posts' })).resolves.not.toStrictEqual({
			totalDocs: 0,
		})
		// When: every table is truncated through exec, and Payload writes again
		await database.exec(WIPE)
		const reseeded = await payload.create({
			collection: 'posts',
			data: { title: 'reseeded', _status: 'published' },
		})
		// Then: only the new data exists, with identities restarted
		await expect(payload.count({ collection: 'posts' })).resolves.toStrictEqual({ totalDocs: 1 })
		expect(reseeded.id).toBe(1)
	})

	// @lat: [[tests#Payload end to end#A forgotten req fails fast with an explanation]]
	test('should fail a nested call that skips req with an error naming the cause', async () => {
		// Given: a request whose transaction holds the only connection
		const req = await openTransaction(payload)
		await payload.create({ collection: 'audits', data: { note: 'holding' }, req })
		try {
			// When: another call, without req, needs a connection
			const error = await rejection(payload.find({ collection: 'users' }))
			// Then: after the wait limit it fails with PGliteConnectionWaitError, not a silent hang
			const causes = errorChain(error)
			expect(causes.some((cause) => cause instanceof PGliteConnectionWaitError)).toBe(true)
		} finally {
			await rollBack(payload, req)
		}
	})

	test('should release the bridge’s only connection when Payload is destroyed', async () => {
		// Given: a Payload that has been serving queries
		await payload.count({ collection: 'users' })
		// When: it is destroyed
		await payload.destroy()
		running = false
		// Then: another client can take the single connection straight away
		const client = new Client({
			connectionString: database.url,
			connectionTimeoutMillis: 2000,
		})
		await client.connect()
		try {
			await expect(client.query('select 1 as one')).resolves.toMatchObject({ rows: [{ one: 1 }] })
		} finally {
			await client.end()
		}
	})
})
