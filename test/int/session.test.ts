/**
 * @description Several clients on one PGlite through the session proxy, and the in-process `query`
 * and `exec`: turns taken whole, transactions kept apart, an abandoned transaction rolled back, and
 * the owner record a busy directory reports.
 */

import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Client, Pool } from 'pg'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { startPGlite } from '../../src/server.js'
import type { RunningPGlite } from '../../src/server.js'

/** @description Whether `promise` settles within `ms`. */
async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
	return Promise.race([
		promise.then(
			() => true,
			() => true,
		),
		new Promise<boolean>((resolve) => {
			setTimeout(resolve, ms, false)
		}),
	])
}

/** @description Sends a CancelRequest for `client`'s backend key, as psql does on Ctrl+C. */
async function cancel(url: string, client: Client): Promise<void> {
	const { processID, secretKey } = client as unknown as { processID: number; secretKey: number }
	const request = Buffer.alloc(16)
	request.writeInt32BE(16, 0)
	request.writeInt32BE(80_877_102, 4)
	request.writeInt32BE(processID, 8)
	request.writeInt32BE(secretKey, 12)
	const { hostname, port } = new URL(url)
	const socket = connect(Number(port), hostname)
	socket.end(request)
	await new Promise((resolve) => {
		socket.once('close', resolve)
	})
}

describe('clients sharing one database', () => {
	let database: RunningPGlite
	const opened: { end: () => Promise<void> }[] = []
	const connectClient = async () => {
		const connection = new Client({ connectionString: database.url })
		await connection.connect()
		opened.push(connection)
		return connection
	}

	beforeEach(async () => {
		database = await startPGlite()
		await database.exec('CREATE TABLE item (id serial PRIMARY KEY, name text NOT NULL)')
	})

	afterEach(async () => {
		await Promise.allSettled(opened.splice(0).map(async (connection) => connection.end()))
		await database.close()
	})

	// @lat: [[tests#Engine#Keeps concurrent clients apart]]
	test('keeps concurrent parameterized queries from different clients apart', async () => {
		// Given: three pools, each a client of its own, as three processes would be
		const pools = [0, 1, 2].map(() => new Pool({ connectionString: database.url, max: 1 }))
		opened.push(...pools)
		// When: they all send extended-protocol queries at once
		const results = await Promise.all(
			pools.flatMap((pool, index) =>
				Array.from({ length: 20 }, async (_, sequence) => {
					const { rows } = await pool.query<{ client: number; sequence: number }>(
						'SELECT $1::int AS client, $2::int AS sequence',
						[index, sequence],
					)
					return rows[0]
				}),
			),
		)
		// Then: every answer went to the client that asked
		expect(results).toStrictEqual(
			[0, 1, 2].flatMap((index) =>
				Array.from({ length: 20 }, (_, sequence) => ({ client: index, sequence })),
			),
		)
	})

	// @lat: [[tests#Engine#A transaction holds the session until it ends]]
	test('gives a transaction the session until it ends', async () => {
		// Given: one client inside a transaction with an uncommitted row
		const writer = await connectClient()
		const reader = await connectClient()
		await writer.query('BEGIN')
		await writer.query("INSERT INTO item (name) VALUES ('draft')")
		// When: another client reads meanwhile
		const read = reader.query<{ count: number }>('SELECT count(*)::int AS count FROM item')
		const waited = !(await settlesWithin(read, 200))
		await writer.query('COMMIT')
		// Then: the read waited for the commit, and saw it
		expect(waited).toBe(true)
		await expect(read).resolves.toMatchObject({ rows: [{ count: 1 }] })
	})

	// @lat: [[tests#Engine#A client that dies mid-transaction is rolled back]]
	test('rolls back a transaction whose client disappears, and serves the next client', async () => {
		// Given: a client inside a transaction, and another waiting for the session to connect
		const doomed = await connectClient()
		doomed.on('error', () => {})
		await doomed.query('BEGIN')
		await doomed.query("INSERT INTO item (name) VALUES ('lost')")
		const survivor = new Client({ connectionString: database.url })
		opened.push(survivor)
		const read = survivor
			.connect()
			.then(async () =>
				survivor.query<{ count: number }>('SELECT count(*)::int AS count FROM item'),
			)
		const waited = !(await settlesWithin(read, 200))
		// When: the first client's connection drops without a COMMIT
		;(
			doomed as unknown as { connection: { stream: { destroy: () => void } } }
		).connection.stream.destroy()
		// Then: the waiting client gets the session, and the write is gone
		expect(waited).toBe(true)
		await expect(read).resolves.toMatchObject({ rows: [{ count: 0 }] })
	})

	// @lat: [[tests#Engine#Cancels a request waiting for its turn]]
	test('cancels a request waiting for its turn, as Ctrl+C in psql does, and keeps the client usable', async () => {
		// Given: one client holding the session in a transaction, and another's queries waiting behind it
		const holder = await connectClient()
		const waiter = await connectClient()
		const keys = [holder, waiter].map((client) => {
			const { processID, secretKey } = client as unknown as { processID: number; secretKey: number }
			return `${String(processID)}:${String(secretKey)}`
		})
		await holder.query('BEGIN')
		for (const send of [
			async () => waiter.query('SELECT $1::int AS n', [1]),
			async () => waiter.query('SELECT 1 AS n'),
		]) {
			const waiting = send()
			await expect(settlesWithin(waiting, 200)).resolves.toBe(false)
			// When: the waiting client's query is cancelled
			await cancel(database.url, waiter)
			// Then: it fails as Postgres reports a cancelled statement, extended protocol or simple
			await expect(waiting).rejects.toMatchObject({ code: '57014' })
		}
		// And: each client has its own key, the holder kept its transaction, and the waiter works after it
		expect(new Set(keys).size).toBe(2)
		await holder.query('COMMIT')
		await expect(waiter.query('SELECT 2 AS n')).resolves.toMatchObject({ rows: [{ n: 2 }] })
	})

	test('answers an SSL request with a refusal instead of hanging', async () => {
		// Given: a client that insists on SSL
		const { hostname, port } = new URL(database.url)
		const insisting = new Client({
			host: hostname,
			port: Number(port),
			user: 'postgres',
			database: 'postgres',
			ssl: { rejectUnauthorized: false },
		})
		// When / Then: it is told no at once
		await expect(insisting.connect()).rejects.toThrow('does not support SSL')
	})

	test('runs query and exec in-process, in turn with connected clients', async () => {
		// Given: a connected client inside a transaction
		const writer = await connectClient()
		await writer.query('BEGIN')
		await writer.query("INSERT INTO item (name) VALUES ('pending')")
		// When: the in-process API is used during it, and after it
		await expect(database.query('SELECT 1')).rejects.toThrow('a transaction is open')
		await writer.query('COMMIT')
		await database.exec(
			"INSERT INTO item (name) VALUES ('a'); INSERT INTO item (name) VALUES ('b')",
		)
		const { rows } = await database.query<{ name: string }>(
			'SELECT name FROM item WHERE id > $1 ORDER BY id',
			[1],
		)
		// Then: the call during the transaction was refused, and the rest ran in order
		expect(rows).toStrictEqual([{ name: 'a' }, { name: 'b' }])
	})

	// @lat: [[tests#Engine#Rolls back a transaction exec leaves open]]
	test('rolls back a transaction exec leaves open, and stays usable', async () => {
		// When: statements open a transaction and do not close it
		const leaked = database.exec("BEGIN; INSERT INTO item (name) VALUES ('leaked')")
		// Then: the call fails, the write is undone, and both paths still work
		await expect(leaked).rejects.toThrow('left a transaction open')
		await expect(database.query('SELECT count(*)::int AS count FROM item')).resolves.toMatchObject({
			rows: [{ count: 0 }],
		})
		const reader = await connectClient()
		await expect(reader.query('SELECT 1 AS ok')).resolves.toMatchObject({ rows: [{ ok: 1 }] })
	})

	test('wipes tables between runs with exec, while a client stays connected', async () => {
		// Given: a connected client and data
		const connected = await connectClient()
		await connected.query("INSERT INTO item (name) VALUES ('old'), ('older')")
		// When: the tables are wiped in-process and the client writes again
		await database.exec('TRUNCATE TABLE item RESTART IDENTITY CASCADE')
		const { rows } = await connected.query<{ id: number }>(
			"INSERT INTO item (name) VALUES ('new') RETURNING id",
		)
		// Then: the connection survived and the identity restarted
		expect(rows).toStrictEqual([{ id: 1 }])
	})
})

describe('the owner record', () => {
	test('names the running holder of a busy directory, and its URL', async () => {
		// Given: a persistent database open in this process
		const root = await mkdtemp(join(tmpdir(), 'payload-pglite-owner-'))
		const first = await startPGlite({ dataDir: root })
		try {
			// When: a second start is attempted
			const error: unknown = await startPGlite({ dataDir: root }).catch((error_: unknown) => error_)
			// Then: the error names this process and carries the URL that reaches its database
			expect(error).toMatchObject({
				code: 'DATABASE_BUSY',
				owner: { pid: process.pid, url: first.url },
			})
			expect((error as Error).message).toContain(`Process ${String(process.pid)} (`)
			expect((error as Error).message).not.toContain('127.0.0.1')
			const joined = new Client({
				connectionString: (error as { owner: { url: string } }).owner.url,
			})
			await joined.connect()
			await expect(joined.query('SELECT 1 AS ok')).resolves.toMatchObject({ rows: [{ ok: 1 }] })
			await joined.end()
		} finally {
			await first.close()
		}
		// And the record is gone once the database is closed
		await expect(access(join(root, '.payload-pglite.json'))).rejects.toThrow('ENOENT')
		await rm(root, { recursive: true, force: true })
	})

	// @lat: [[tests#Engine#Ignores a stale owner record]]
	test('ignores a record left by a process that no longer runs', async () => {
		// Given: a busy directory whose record names a dead process
		const root = await mkdtemp(join(tmpdir(), 'payload-pglite-stale-owner-'))
		const first = await startPGlite({ dataDir: root })
		const record = join(root, '.payload-pglite.json')
		const live: unknown = JSON.parse(await readFile(record, 'utf8'))
		await writeFile(record, JSON.stringify({ ...(live as object), pid: 2 ** 22 + 1 }))
		try {
			// When: a second start is attempted
			const error: unknown = await startPGlite({ dataDir: root }).catch((error_: unknown) => error_)
			// Then: it is busy, with no owner to join
			expect(error).toMatchObject({ code: 'DATABASE_BUSY', owner: undefined })
			expect((error as Error).message).toMatch(/^Another process/u)
		} finally {
			await first.close()
			await rm(root, { recursive: true, force: true })
		}
	})
})
