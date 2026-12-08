/**
 * @description The protocol corners the session proxy has to get right beyond plain queries: COPY
 * out, COPY FROM STDIN refused before it can stop PGlite, LISTEN/NOTIFY, the state clients share
 * through PGlite's single session, and how a long transaction holds other clients (Payload
 * included) back.
 */

import { buildConfig, getPayload } from 'payload'
import type { Payload } from 'payload'
import { Client } from 'pg'
import type { Notification } from 'pg'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { withPGlite } from '../../src/index.js'
import { startPGlite } from '../../src/server.js'
import type { RunningPGlite } from '../../src/server.js'
import { adapters, collections } from '../helpers/contract.js'
import { wireClient } from '../helpers/wire.js'
import type { Message } from '../helpers/wire.js'

const text = (messages: readonly Message[], type: string): string[] =>
	messages.filter((message) => message.type === type).map((message) => message.body.toString())

/** @description Notifications `client` receives within `ms`. */
async function notificationsOf(client: Client, ms: number, action: () => Promise<unknown>) {
	const received: Notification[] = []
	const listener = (notification: Notification) => {
		received.push(notification)
	}
	client.on('notification', listener)
	await action()
	await new Promise((resolve) => {
		setTimeout(resolve, ms)
	})
	client.off('notification', listener)
	return received.map(({ channel, payload }) => ({ channel, payload }))
}

/** @description A parameterized query on the unnamed statement, as pg and Payload send them. */
async function ask(client: Client, value: number) {
	const { rows } = await client.query<{ value: number }>('SELECT $1::int AS value', [value])
	return rows[0]?.value
}

describe('the session proxy', () => {
	let database: RunningPGlite
	const opened: { end: () => Promise<void> }[] = []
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

	describe('COPY', () => {
		test('copies rows out to the client', async () => {
			// Given: rows in the table
			await database.exec("INSERT INTO item VALUES (1, 'first'), (2, 'second')")
			const wire = await wireClient(database.url)
			// When: they are copied to the client
			const replies = await wire.query('COPY item TO STDOUT')
			// Then: every row arrives as CopyData, then CopyDone and the command tag
			// PGlite reports its settings (ParameterStatus) after each command; they change nothing here
			expect(replies.map((message) => message.type).filter((type) => type !== 'S')).toStrictEqual([
				'H',
				'd',
				'd',
				'c',
				'C',
				'Z',
			])
			expect(text(replies, 'd')).toStrictEqual(['1\tfirst\n', '2\tsecond\n'])
			wire.close()
		})
	})

	describe('LISTEN and NOTIFY', () => {
		test('delivers a notification to the client that listens and notifies', async () => {
			const client = await connectClient()
			await client.query('LISTEN changes')
			const received = await notificationsOf(client, 100, async () =>
				client.query("NOTIFY changes, 'mine'"),
			)
			expect(received).toStrictEqual([{ channel: 'changes', payload: 'mine' }])
		})

		test('does not deliver another client’s notification to the listener', async () => {
			// Given: one client listening, another notifying, as a dev server and a seed would
			const listener = await connectClient()
			const notifier = await connectClient()
			await listener.query('LISTEN changes')
			// When: the other client notifies
			const toListener = await notificationsOf(listener, 200, async () =>
				notifier.query("NOTIFY changes, 'theirs'"),
			)
			// Then: PGlite has one session, so the listener is that session, not its client: the
			// notification comes back on the connection that ran the NOTIFY, never to the listener
			expect(toListener).toStrictEqual([])
		})
	})

	describe('state shared through the single session', () => {
		test('shares settings changed with SET', async () => {
			const first = await connectClient()
			const second = await connectClient()
			await first.query("SET application_name = 'set by the first client'")
			const { rows } = await second.query<{ name: string }>('SELECT current_setting($1) AS name', [
				'application_name',
			])
			expect(rows).toStrictEqual([{ name: 'set by the first client' }])
		})

		test('shares temporary tables', async () => {
			const first = await connectClient()
			const second = await connectClient()
			await first.query('CREATE TEMP TABLE scratch (n int)')
			await first.query('INSERT INTO scratch VALUES (1)')
			await expect(second.query('SELECT n FROM scratch')).resolves.toMatchObject({
				rows: [{ n: 1 }],
			})
		})

		// @lat: [[tests#Engine#Session state is shared between clients]]
		test('shares named prepared statements, so two clients cannot reuse one name', async () => {
			// Given: two clients that each prepare a statement under the same name
			const first = await connectClient()
			const second = await connectClient()
			await first.query({ name: 'lookup', text: 'SELECT 1 AS one' })
			// When: the second prepares its own under that name
			const clash = second.query({ name: 'lookup', text: 'SELECT 2 AS two' })
			// Then: Postgres refuses it, as it would within one connection
			await expect(clash).rejects.toThrow('prepared statement "lookup" already exists')
		})

		test('keeps unnamed statements, which pg and Payload use, apart', async () => {
			const first = await connectClient()
			const second = await connectClient()
			// Both clients send at once, interleaved
			const answers = await Promise.all(
				Array.from({ length: 15 }, async (_, index) =>
					Promise.all([ask(first, index), ask(second, 100 + index)]),
				),
			)
			expect(answers).toStrictEqual(Array.from({ length: 15 }, (_, index) => [index, 100 + index]))
		})
	})
})

/** @description A short wait limit, which the transaction below outlasts. */
const WAIT_TIMEOUT_MS = 1000

describe.each(adapters.filter(({ form }) => form === 'wrapper'))(
	'a long transaction beside $name',
	({ adapter }) => {
		let database: RunningPGlite
		let payload: Payload

		beforeEach(async () => {
			database = await startPGlite()
			const config = await buildConfig({
				secret: 'payload-pglite-protocol',
				telemetry: false,
				collections: collections(),
				db: withPGlite(adapter(), {
					url: database.url,
					connectionTimeoutMs: WAIT_TIMEOUT_MS,
				}),
			})
			payload = await getPayload({ key: `protocol-${crypto.randomUUID()}`, config })
		})

		afterEach(async () => {
			await payload.destroy()
			await database.close()
		})

		// @lat: [[tests#Payload end to end#A long transaction elsewhere delays Payload without failing it]]
		test('holds Payload’s queries until it commits, longer than connectionTimeoutMs, without failing them', async () => {
			// Given: another client (a seed, psql) inside a transaction
			const seed = new Client({ connectionString: database.url })
			await seed.connect()
			await seed.query('BEGIN')
			await seed.query(
				"INSERT INTO audits (note, updated_at, created_at) VALUES ('seeding', now(), now())",
			)
			// When: Payload serves a request during it, and the transaction lasts past the wait limit
			const startedAt = Date.now()
			const request = payload.count({ collection: 'audits' })
			await new Promise((resolve) => {
				setTimeout(resolve, WAIT_TIMEOUT_MS * 2)
			})
			await seed.query('COMMIT')
			const counted = await request
			const waited = Date.now() - startedAt
			await seed.end()
			// Then: the request waited for the commit and saw it; the wait limit doesn't apply,
			// because Payload already had its connection: only the session was busy
			expect(counted).toStrictEqual({ totalDocs: 1 })
			expect(waited).toBeGreaterThanOrEqual(WAIT_TIMEOUT_MS * 2)
		})
	},
)
