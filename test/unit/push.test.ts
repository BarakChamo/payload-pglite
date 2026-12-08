/** @description The schema push forced on the first connect to each database, and only then. */

import { afterEach, describe, expect, test } from 'vitest'

import { withFirstPushForced } from '../../src/push.js'

const FORCE_PUSH = 'PAYLOAD_FORCE_DRIZZLE_PUSH'

/** @description The setting as a connect would see it. */
const observe = (seen: (string | undefined)[]) => async () => {
	seen.push(process.env[FORCE_PUSH])
}

describe('withFirstPushForced', () => {
	afterEach(() => {
		Reflect.deleteProperty(process.env, FORCE_PUSH)
	})

	// @lat: [[tests#Adapter fit#Forces the push once per database]]
	test('should force the first connect to a database and not the next', async () => {
		// Given: a database this process has not connected to
		const seen: (string | undefined)[] = []
		const url = `postgresql://127.0.0.1:1/postgres?application_name=${crypto.randomUUID()}`
		// When: it connects twice, as a hot reload does
		await withFirstPushForced(url, observe(seen))
		await withFirstPushForced(url, observe(seen))
		// Then: forced once, and the environment is left as it was
		expect(seen).toStrictEqual(['true', undefined])
		expect(process.env[FORCE_PUSH]).toBeUndefined()
	})

	// @lat: [[tests#Adapter fit#Restores the push setting after overlapping connects]]
	test('should restore an existing setting, even when first connects overlap', async () => {
		// Given: a setting of the caller's, and two new databases connecting at once
		process.env[FORCE_PUSH] = 'false'
		const seen: (string | undefined)[] = []
		const release = { first: (): void => {} }
		const first = withFirstPushForced(
			`postgresql://127.0.0.1:1/a${crypto.randomUUID()}`,
			async () => {
				seen.push(process.env[FORCE_PUSH])
				await new Promise<void>((resolve) => {
					release.first = resolve
				})
			},
		)
		// When: the second finishes while the first is still connecting
		await withFirstPushForced(`postgresql://127.0.0.1:1/b${crypto.randomUUID()}`, observe(seen))
		const during = process.env[FORCE_PUSH]
		release.first()
		await first
		// Then: both were forced, the setting held until the last finished, then came back
		expect(seen).toStrictEqual(['true', 'true'])
		expect(during).toBe('true')
		expect(process.env[FORCE_PUSH]).toBe('false')
	})

	// @lat: [[tests#Adapter fit#Retries the forced push after a failed connect]]
	test('should try again after a failed connect', async () => {
		// Given: a database whose first connect fails
		const url = `postgresql://127.0.0.1:1/postgres?application_name=${crypto.randomUUID()}`
		const seen: (string | undefined)[] = []
		await expect(
			withFirstPushForced(url, async () => {
				throw new Error('refused')
			}),
		).rejects.toThrow('refused')
		// When: it connects again
		await withFirstPushForced(url, observe(seen))
		// Then: the push is still forced, since none happened
		expect(seen).toStrictEqual(['true'])
		expect(process.env[FORCE_PUSH]).toBeUndefined()
	})
})
