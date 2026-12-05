/**
 * @description The docs site on PGlite through the Vercel Postgres adapter and the plugin: editors
 * sign in, drafts stay private, published pages are public, and every save is a version.
 */

import { getPayload } from 'payload'
import type { Payload } from 'payload'
import { startPGlite } from 'payload-pglite/server'
import type { RunningPGlite } from 'payload-pglite/server'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { docsConfig } from './src/config.js'

describe('Vercel Postgres with the plugin', () => {
	let database: RunningPGlite
	let payload: Payload

	beforeAll(async () => {
		database = await startPGlite()
		payload = await getPayload({
			key: 'vercel-plugin-example',
			config: await docsConfig({
				POSTGRES_URL: 'postgres://docs@ep-example.neon.tech/docs',
				PAYLOAD_PGLITE_URL: database.url,
			}),
		})
	})

	afterAll(async () => {
		await payload.destroy()
		await database.close()
	})

	test('an editor signs in, drafts a page, and publishes it for everyone', async () => {
		const credentials = { email: 'editor@example.com', password: 'correct horse' }
		const account = await payload.create({
			collection: 'editors',
			data: credentials,
			overrideAccess: true,
		})
		// Sign-in hashes and checks the password and writes a session row, all through PGlite.
		const { token } = await payload.login({ collection: 'editors', data: credentials })
		expect(token).toStrictEqual(expect.any(String))
		const editor = { ...account, collection: 'editors' }

		const draft = await payload.create({
			collection: 'pages',
			data: { title: 'Getting started', slug: 'getting-started', body: 'TODO' },
			draft: true,
			overrideAccess: false,
			user: editor,
		})
		const publicView = async () =>
			payload.find({
				collection: 'pages',
				overrideAccess: false,
				where: { slug: { equals: 'getting-started' } },
			})
		const beforePublishing = await publicView()
		expect(beforePublishing.totalDocs).toBe(0)

		await payload.update({
			collection: 'pages',
			id: draft.id,
			data: { body: 'Install the package.', _status: 'published' },
			overrideAccess: false,
			user: editor,
		})
		const afterPublishing = await publicView()
		expect(afterPublishing.docs).toMatchObject([{ body: 'Install the package.' }])

		const versions = await payload.findVersions({
			collection: 'pages',
			where: { parent: { equals: draft.id } },
			overrideAccess: true,
		})
		expect(versions.totalDocs).toBeGreaterThanOrEqual(2)
	})

	test('the unique slug is enforced by Postgres itself', async () => {
		const data = { title: 'FAQ', slug: 'faq', _status: 'published' as const }
		await payload.create({ collection: 'pages', data, overrideAccess: true })
		await expect(
			payload.create({ collection: 'pages', data, overrideAccess: true }),
		).rejects.toThrow(/slug/u)
	})
})
