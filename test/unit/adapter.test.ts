/**
 * @description What withPGlite changes on a Payload Postgres adapter and what it refuses, with real
 * adapter factories for construction and a recording stand-in for the initialised adapter.
 */

import { postgresAdapter } from '@payloadcms/db-postgres'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { vercelPostgresAdapter } from '@payloadcms/db-vercel-postgres'
import { describe, expect, test } from 'vitest'

import { withPGlite } from '../../src/adapter.js'
import { fakeAdapter, initialise, URL } from './adapter-fakes.js'

describe('withPGlite without a PGlite URL', () => {
	// @lat: [[tests#Production safety#Passes the adapter through without a URL]]
	test('should return the very same adapter, so a deployed config is untouched', () => {
		// Given: a real Postgres adapter and no PGlite URL, as in a deployment
		const adapter = postgresAdapter({
			pool: { connectionString: 'postgres://db.example.invalid/x' },
		})
		// When / Then: the wrapper hands it back unchanged
		expect(withPGlite(adapter)).toBe(adapter)
		expect(withPGlite(adapter, { url: undefined })).toBe(adapter)
	})

	test('should leave a non-Postgres adapter alone when no URL is set', () => {
		// Given: a SQLite adapter, which a project may use for unit suites
		const adapter = sqliteAdapter({ client: { url: 'file::memory:' } })
		// When / Then: without a URL nothing is checked or changed
		expect(withPGlite(adapter)).toBe(adapter)
	})
})

describe('withPGlite with a PGlite URL', () => {
	test.each([
		['@payloadcms/db-postgres', postgresAdapter({ pool: { connectionString: 'postgres://x/y' } })],
		['@payloadcms/db-vercel-postgres', vercelPostgresAdapter({})],
	])('should accept %s and keep its identity fields', (_name, adapter) => {
		// Given: one of Payload's own Postgres adapters
		// When: it is wrapped for PGlite
		const wrapped = withPGlite(adapter, { url: URL })
		// Then: Payload still sees a Postgres adapter with the same ID type, through a new init
		expect(wrapped).not.toBe(adapter)
		expect(wrapped).toMatchObject({ name: 'postgres', defaultIDType: adapter.defaultIDType })
		expect(wrapped.init).not.toBe(adapter.init)
	})

	test('should refuse a non-Postgres adapter', () => {
		// Given: a SQLite adapter
		const adapter = sqliteAdapter({ client: { url: 'file::memory:' } })
		// When / Then: wrapping it for PGlite names what is expected
		expect(() => withPGlite(adapter, { url: URL })).toThrow(
			'withPGlite: expected a Payload Postgres adapter (@payloadcms/db-postgres or @payloadcms/db-vercel-postgres), received "sqlite".',
		)
	})

	test.each([
		['a remote host', 'postgres://postgres@db.example.com:5432/postgres'],
		['another protocol', 'mysql://root@127.0.0.1:3306/app'],
		['a malformed URL', 'not a url'],
		['an empty string', ''],
	])('should refuse %s as the PGlite URL', (_case, url) => {
		// Given: a Postgres adapter
		const { adapter } = fakeAdapter()
		// When / Then: a URL PGlite cannot be serving is refused before anything connects
		expect(() => withPGlite(adapter, { url })).toThrow(
			new TypeError(
				'withPGlite: the PGlite URL must be a postgres:// URL on 127.0.0.1, localhost or [::1]. ' +
					'Pass the URL the payload-pglite command or startPGlite gives you.',
			),
		)
	})

	// @lat: [[tests#Production safety#Keeps credentials out of option errors]]
	test('should keep a credential-bearing URL out of the error message', () => {
		// Given: a remote URL with a password in it
		const { adapter } = fakeAdapter()
		// When: it is refused
		const refusal = (): unknown =>
			withPGlite(adapter, { url: 'postgres://app:s3cret@db.example.com/app' })
		// Then: the message does not repeat the secret
		expect(refusal).toThrow(TypeError)
		expect(refusal).not.toThrow('s3cret')
	})

	test('should accept localhost and the postgres:// scheme', () => {
		// Given: the other loopback spelling and the short scheme
		const { adapter } = fakeAdapter()
		// When / Then: both are valid PGlite URLs
		expect(() =>
			withPGlite(adapter, { url: 'postgres://postgres@localhost:5432/postgres' }),
		).not.toThrow()
		expect(() =>
			withPGlite(adapter, { url: 'postgresql://postgres@[::1]:5432/postgres' }),
		).not.toThrow()
	})

	test('should refuse a connection timeout that is not a positive whole number of milliseconds', () => {
		// Given: a Postgres adapter
		const { adapter } = fakeAdapter()
		// When / Then: zero, negative and fractional timeouts are configuration mistakes
		for (const connectionTimeoutMs of [0, -1, 1.5]) {
			expect(() => withPGlite(adapter, { url: URL, connectionTimeoutMs })).toThrow(
				new TypeError('withPGlite: connectionTimeoutMs must be a positive integer.'),
			)
		}
	})
})

describe('withPGlite initialisation', () => {
	// @lat: [[tests#Adapter fit#Uses one connection and the wait timeout]]
	test('should connect to the PGlite URL with one connection and the wait timeout, keeping other pool options', () => {
		// Given: an adapter configured for a remote database, with its own pool options
		const { adapter } = fakeAdapter()
		// When: it is wrapped and initialised
		const db = initialise(withPGlite(adapter, { url: URL, connectionTimeoutMs: 5000 }))
		// Then: PGlite's URL and limits win, and unrelated options survive
		expect(db.poolOptions).toStrictEqual({
			connectionString: URL,
			ssl: false,
			max: 1,
			connectionTimeoutMillis: 5000,
		})
	})

	test('should default the wait timeout to 30 seconds', () => {
		// Given / When: an adapter wrapped without a timeout
		const db = initialise(withPGlite(fakeAdapter().adapter, { url: URL }))
		// Then: callers wait up to 30 s for the connection
		expect(db.poolOptions).toMatchObject({ connectionTimeoutMillis: 30_000 })
	})

	test('should drop read replicas, which would open more connections than PGlite serves', () => {
		// Given / When: an adapter configured with a read replica
		const db = initialise(withPGlite(fakeAdapter().adapter, { url: URL }))
		// Then: no replica is configured
		expect(db.readReplicaOptions).toBeUndefined()
	})

	// @lat: [[tests#Adapter fit#Refuses forceUseVercelPostgres]]
	test('should refuse forceUseVercelPostgres, whose driver PGlite cannot serve', () => {
		// Given: a Vercel adapter forced onto Neon's WebSocket driver
		const { adapter } = fakeAdapter({ overrides: { forceUseVercelPostgres: true } })
		// When / Then: initialisation stops with the reason
		expect(() => initialise(withPGlite(adapter, { url: URL }))).toThrow(
			'withPGlite: `forceUseVercelPostgres` sends queries through Neon’s WebSocket driver',
		)
	})

	// @lat: [[tests#Adapter fit#Refuses Payload before 3.94]]
	test('should refuse a Payload older than 3.94, which has no transaction-aware lock lookup', () => {
		// Given: an adapter without findDocumentLocks, as before Payload 3.94
		const { adapter } = fakeAdapter({ overrides: { findDocumentLocks: undefined } })
		// When / Then: initialisation names the minimum version
		expect(() => initialise(withPGlite(adapter, { url: URL }))).toThrow(
			'Use Payload 3.94 or later.',
		)
	})
})
