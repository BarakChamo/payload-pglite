/**
 * @description `startPGlite` through the real wire driver: persistence, isolation, the directory
 * lease, in-memory databases and sanitized startup failures.
 */

import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { PGlite } from '@electric-sql/pglite'
import { Pool } from 'pg'
import { describe, expect, test, vi } from 'vitest'

import { PGliteStartError, startPGlite } from '../../src/server.js'

async function open(dataDir?: string) {
	const database = await startPGlite({ dataDir })
	const pool = new Pool({ connectionString: database.url, max: 1 })
	return {
		database,
		pool,
		close: async () => {
			await pool.end()
			await database.close()
		},
	}
}

describe('startPGlite', () => {
	// @lat: [[tests#Engine#Releases the lock when startup fails]]
	test('releases directory ownership when engine initialization fails', async () => {
		// Given: storage ownership succeeds but the provider cannot initialize its engine.
		const root = await mkdtemp(join(tmpdir(), 'payload-pglite-failure-'))
		vi.spyOn(PGlite, 'create').mockRejectedValueOnce(new Error('private provider detail'))
		try {
			// When: initialization fails and a healthy owner subsequently opens the directory.
			const failed = await startPGlite({ dataDir: root }).catch((error: unknown) => error)
			await expect(access(`${root}.lock`)).rejects.toThrow('ENOENT')
			const healthy = await open(root)
			await healthy.close()
			// Then: the failure is sanitized, keeps its cause, and no stale lease prevents recovery.
			expect(failed).toBeInstanceOf(PGliteStartError)
			expect(failed).toMatchObject({
				code: 'DATABASE_UNAVAILABLE',
				message: 'The PGlite database could not be started.',
				cause: new Error('private provider detail'),
			})
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})

	test('isolates two worktrees and serializes concurrent parameterized queries correctly', async () => {
		// Given: separate checkout-local data directories and dynamically allocated ports.
		const root = await mkdtemp(join(tmpdir(), 'payload-pglite-isolation-'))
		const first = await open(join(root, 'checkout-a'))
		const second = await open(join(root, 'checkout-b'))
		try {
			// When: both databases receive independent writes and concurrent parameterized reads.
			await first.pool.query('CREATE TABLE example (name text PRIMARY KEY)')
			await second.pool.query('CREATE TABLE example (name text PRIMARY KEY)')
			await first.pool.query('INSERT INTO example VALUES ($1)', ['first'])
			await second.pool.query('INSERT INTO example VALUES ($1)', ['second'])
			const reads = await Promise.all(
				Array.from({ length: 32 }, async (_, index) => {
					const result = await first.pool.query<{ name: string; sequence: number }>(
						'SELECT name, $1::int AS sequence FROM example',
						[index],
					)
					return result.rows
				}),
			)
			// Then: URLs differ, parameters never cross, and each database owns its own rows.
			expect(first.database.url).not.toBe(second.database.url)
			expect(reads).toStrictEqual(
				Array.from({ length: 32 }, (_, sequence) => [{ name: 'first', sequence }]),
			)
			const secondRows = await second.pool.query('SELECT name FROM example')
			expect(secondRows.rows).toStrictEqual([{ name: 'second' }])
		} finally {
			await first.close()
			await second.close()
			await rm(root, { recursive: true, force: true })
		}
	})

	test('preserves commits across restart and rolls back failed transactions', async () => {
		// Given: a persistent database with one committed row.
		const root = await mkdtemp(join(tmpdir(), 'payload-pglite-restart-'))
		const dataDir = join(root, 'database')
		const first = await open(dataDir)
		try {
			await first.pool.query('CREATE TABLE example (id int PRIMARY KEY)')
			await first.pool.query('INSERT INTO example VALUES (1)')
			// When: a transaction fails after a write and is rolled back.
			const transaction = await first.pool.connect()
			try {
				await transaction.query('BEGIN')
				await transaction.query('INSERT INTO example VALUES (2)')
				await expect(transaction.query('INSERT INTO example VALUES (1)')).rejects.toThrow(
					'duplicate key',
				)
				await transaction.query('ROLLBACK')
			} finally {
				transaction.release()
			}
		} finally {
			await first.close()
		}
		const restarted = await open(dataDir)
		try {
			// Then: only committed state survives, and the directory lock was released.
			const rows = await restarted.pool.query('SELECT id FROM example ORDER BY id')
			expect(rows.rows).toStrictEqual([{ id: 1 }])
		} finally {
			await restarted.close()
			await rm(root, { recursive: true, force: true })
		}
	})

	// @lat: [[tests#Engine#Refuses a second owner of a data directory]]
	test('refuses a second owner of the same data directory', async () => {
		// Given: an already running database in this checkout.
		const root = await mkdtemp(join(tmpdir(), 'payload-pglite-lock-'))
		const first = await open(root)
		try {
			// When: another launcher tries to open that directory.
			const second = startPGlite({ dataDir: root })
			// Then: it fails explicitly instead of corrupting the first owner's data.
			await expect(second).rejects.toMatchObject({
				name: 'PGliteStartError',
				code: 'DATABASE_BUSY',
			})
			const alive = await first.pool.query('SELECT 1 AS alive')
			expect(alive.rows).toStrictEqual([{ alive: 1 }])
		} finally {
			await first.close()
			await rm(root, { recursive: true, force: true })
		}
	})

	test('rejects invalid paths and reports unavailable storage without leaking provider details', async () => {
		// Given: empty input and a file where a database directory is expected.
		const root = await mkdtemp(join(tmpdir(), 'payload-pglite-storage-'))
		const file = join(root, 'file')
		await writeFile(file, 'not a directory')
		try {
			// When: initialization is attempted.
			const invalid = startPGlite({ dataDir: '  ' })
			const unavailable = startPGlite({ dataDir: file })
			// Then: callers receive distinct, sanitized startup failures.
			await expect(invalid).rejects.toMatchObject({ code: 'INVALID_DIRECTORY' })
			await expect(unavailable).rejects.toMatchObject({
				code: 'DATABASE_UNAVAILABLE',
				message: 'The PGlite database could not be started.',
			})
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})

	test('runs in memory without a directory, and forgets everything on close', async () => {
		// Given: two in-memory databases, one after the other
		const first = await open()
		await first.pool.query('CREATE TABLE example (id int PRIMARY KEY)')
		await first.close()
		const second = await open()
		try {
			// When: the second looks for the first one's table
			const tables = await second.pool.query(
				"SELECT count(*)::int AS count FROM information_schema.tables WHERE table_name = 'example'",
			)
			// Then: nothing survived, and no lease was needed
			expect(tables.rows).toStrictEqual([{ count: 0 }])
		} finally {
			await second.close()
		}
	})

	test('closes once however often close is called', async () => {
		// Given: a running database
		const database = await startPGlite()
		// When: two callers close it at once, and again later
		await Promise.all([database.close(), database.close()])
		await database.close()
		// Then: the port no longer accepts connections
		const pool = new Pool({ connectionString: database.url, max: 1, connectionTimeoutMillis: 2000 })
		await expect(pool.query('SELECT 1')).rejects.toThrow('ECONNREFUSED')
		await pool.end()
	})
})
