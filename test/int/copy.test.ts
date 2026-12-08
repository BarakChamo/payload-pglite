/**
 * @description COPY … FROM STDIN, which would stop PGlite for every client, refused with an
 * explanation over both protocols and in-process, leaving the database up.
 */

import { Client } from 'pg'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { startPGlite } from '../../src/server.js'
import type { RunningPGlite } from '../../src/server.js'
import { frame, wireClient } from '../helpers/wire.js'
import type { Message } from '../helpers/wire.js'

/** @description The text of each ErrorResponse among `messages`. */
const errors = (messages: readonly Message[]) =>
	messages.filter((message) => message.type === 'E').map((message) => message.body.toString())

describe('COPY FROM STDIN, which PGlite cannot serve', () => {
	let database: RunningPGlite
	const opened: Client[] = []
	const connectClient = async () => {
		const client = new Client({ connectionString: database.url })
		await client.connect()
		opened.push(client)
		return client
	}

	beforeEach(async () => {
		database = await startPGlite()
		await database.exec('CREATE TABLE item (id int PRIMARY KEY, name text NOT NULL)')
	})

	afterEach(async () => {
		await Promise.allSettled(opened.splice(0).map(async (client) => client.end()))
		await database.close()
	})

	// @lat: [[tests#Engine#COPY FROM STDIN is refused and the database stays up]]
	test('is refused with an explanation over the simple protocol, and the database stays up', async () => {
		// Given: a client that starts a COPY FROM STDIN, as psql's \copy or pg-copy-streams do
		const wire = await wireClient(database.url)
		// When: the statement arrives
		const replies = await wire.query('COPY item (id, name) FROM STDIN')
		// Then: an ordinary error ends it, and every client can still use the database
		expect(replies.map((message) => message.type)).not.toContain('G')
		expect(errors(replies).join('\n')).toContain('COPY FROM STDIN is not supported')
		expect(replies.at(-1)?.type).toBe('Z')
		await expect(wire.query('SELECT 1')).resolves.toContainEqual(
			expect.objectContaining({ type: 'C' }),
		)
		const other = await connectClient()
		await expect(other.query('SELECT count(*)::int AS count FROM item')).resolves.toMatchObject({
			rows: [{ count: 0 }],
		})
		await expect(database.query('SELECT 1 AS ok')).resolves.toMatchObject({ rows: [{ ok: 1 }] })
		wire.close()
	})

	test('is refused over the extended protocol, keeping the statement name', async () => {
		// Given: a named Parse, Bind, Execute and Sync of a COPY FROM STDIN
		const wire = await wireClient(database.url)
		const bind = Buffer.concat([Buffer.from('\0load\0'), Buffer.alloc(6)])
		const execute = Buffer.concat([Buffer.from('\0'), Buffer.alloc(4)])
		// When: the batch is sent
		const parse = Buffer.concat([Buffer.from('load\0COPY item FROM STDIN\0'), Buffer.alloc(2)])
		const replies = await wire.send(
			frame('P', parse),
			frame('B', bind),
			frame('E', execute),
			frame('S'),
		)
		// Then: it fails with the explanation, and the session answers the next query
		expect(errors(replies).join('\n')).toContain('COPY FROM STDIN is not supported')
		expect(replies.at(-1)?.type).toBe('Z')
		await expect(wire.query('SELECT 1')).resolves.toContainEqual(
			expect.objectContaining({ type: 'C' }),
		)
		wire.close()
	})

	test('fails a transaction like any error, which then rolls back cleanly', async () => {
		// Given: a pg client inside a transaction with a write
		const client = await connectClient()
		await client.query('BEGIN')
		await client.query("INSERT INTO item VALUES (1, 'kept?')")
		// When: a COPY FROM STDIN is attempted, then the transaction is rolled back
		await expect(client.query('COPY item FROM STDIN')).rejects.toThrow(
			'COPY FROM STDIN is not supported',
		)
		await client.query('ROLLBACK')
		// Then: nothing was written, and the database is free for others
		await expect(database.query('SELECT count(*)::int AS count FROM item')).resolves.toMatchObject({
			rows: [{ count: 0 }],
		})
	})

	// @lat: [[tests#Engine#COPY FROM STDIN is refused in-process]]
	test('is refused in-process, where it would block Node.js itself', async () => {
		await expect(database.exec('COPY item FROM STDIN')).rejects.toThrow(
			'COPY FROM STDIN is not supported',
		)
		await expect(database.query('COPY item FROM STDIN')).rejects.toThrow(
			'COPY FROM STDIN is not supported',
		)
		await expect(database.query('SELECT 1 AS ok')).resolves.toMatchObject({ rows: [{ ok: 1 }] })
	})
})
