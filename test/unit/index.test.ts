/**
 * @description Proves the root export, the one a deployed Payload config imports, never loads the
 * PGlite engine, its socket server or the directory lease: production builds trace only what this
 * entry imports.
 */

import { describe, expect, test, vi } from 'vitest'

const loaded: string[] = []

vi.mock('@electric-sql/pglite', () => {
	loaded.push('@electric-sql/pglite')
	return {}
})
vi.mock('@electric-sql/pglite-socket', () => {
	loaded.push('@electric-sql/pglite-socket')
	return {}
})
vi.mock('proper-lockfile', () => {
	loaded.push('proper-lockfile')
	return {}
})

describe('payload-pglite root export', () => {
	// @lat: [[tests#Production safety#Root entry never loads the engine]]
	test('should expose the wrapper, the plugin and the wait error without loading the engine', async () => {
		// Given: module factories that record any engine import
		// When: the root export is loaded, as a Payload config does
		const root = await import('../../src/index.js')
		// Then: the public API is present and nothing engine-side was imported
		expect(Object.keys(root).toSorted()).toStrictEqual([
			'PGLITE_PLUGIN_SLUG',
			'PGliteConnectionWaitError',
			'pglitePlugin',
			'withPGlite',
		])
		expect(loaded).toStrictEqual([])
	})

	test('should record an engine import, so the check above can fail', async () => {
		// Given: the same recording factories
		// When: the server entry, which owns the engine, is loaded
		await import('../../src/exports/server.js')
		// Then: the lease library is recorded; the engine itself loads lazily on start
		expect(loaded).toContain('proper-lockfile')
	})
})
