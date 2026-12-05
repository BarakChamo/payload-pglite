/** @description Pins the plugin form: it wraps `db` like withPGlite, or leaves the config alone. */

import { postgresAdapter } from '@payloadcms/db-postgres'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import type { Config } from 'payload'
import { describe, expect, test } from 'vitest'

import { PGLITE_PLUGIN_SLUG, pglitePlugin } from '../../src/plugin.js'

const URL = 'postgresql://postgres:postgres@127.0.0.1:54321/postgres?sslmode=disable'

function config(db: Config['db']): Config {
	return { secret: 'test-secret', db }
}

describe('pglitePlugin', () => {
	test('should return the config unchanged when no PGlite URL is set', async () => {
		// Given: a deployed config
		const input = config(postgresAdapter({ pool: { connectionString: 'postgres://db/x' } }))
		// When: the plugin runs without a URL
		const output = await pglitePlugin()(input)
		// Then: Payload receives the same config object
		expect(output).toBe(input)
	})

	test('should wrap the configured Postgres adapter when a PGlite URL is set', async () => {
		// Given: a config with a Postgres adapter
		const db = postgresAdapter({ pool: { connectionString: 'postgres://db/x' } })
		const input = config(db)
		// When: the plugin runs with a URL
		const output = await pglitePlugin({ url: URL })(input)
		// Then: only db changed, to the wrapped adapter
		expect(output).not.toBe(input)
		expect(output.secret).toBe(input.secret)
		expect(output.db).toMatchObject({ name: 'postgres' })
		expect(output.db.init).not.toBe(db.init)
	})

	test('should identify itself and run before other plugins', () => {
		// Given / When: a plugin instance
		const plugin = pglitePlugin({ url: URL })
		// Then: its slug supports discovery and its order puts the wrapped db in place early
		expect(plugin.slug).toBe(PGLITE_PLUGIN_SLUG)
		expect(plugin.order).toBe(-100)
		expect(plugin.options).toStrictEqual({ url: URL })
	})

	test('should refuse a non-Postgres adapter, as withPGlite does', () => {
		// Given: a SQLite config
		const input = config(sqliteAdapter({ client: { url: 'file::memory:' } }))
		// When / Then: the plugin refuses it with the wrapper's message
		expect(() => {
			void pglitePlugin({ url: URL })(input)
		}).toThrow('withPGlite: expected a Payload Postgres adapter')
	})

	test('should refuse invalid options as soon as it is created', () => {
		// Given / When / Then: a remote URL fails at the call site, before any config is built
		expect(() => pglitePlugin({ url: 'postgres://db.example.com/app' })).toThrow(
			'pglitePlugin: the PGlite URL must be a postgres:// URL',
		)
	})
})
