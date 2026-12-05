import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { postgresAdapter } from '@payloadcms/db-postgres'
import { buildConfig } from 'payload'
import { withPGlite } from 'payload-pglite'

import { collections } from '../test/helpers/collections.js'

// Not import.meta.dirname: Next.js (Turbopack) leaves it undefined when it bundles this config.
const dirname = path.dirname(fileURLToPath(import.meta.url))

// Where `payload generate:importmap` looks for the admin's app folder.
process.env['ROOT_DIR'] ??= dirname

const devUser = { email: 'dev@payloadcms.com', password: 'test' }

/**
 * @description The dev app's config, written as a deployed app would write it: Payload's own
 * Postgres adapter, wrapped with `withPGlite`. `npm run dev` starts it under the `payload-pglite`
 * command, which sets `PAYLOAD_PGLITE_URL`; without that variable the adapter connects to
 * `DATABASE_URL` as shipped.
 */
export default buildConfig({
	admin: {
		autoLogin: process.env['DEV_AUTOLOGIN'] === '0' ? false : devUser,
		importMap: { baseDir: path.resolve(dirname) },
		user: 'users',
	},
	collections: collections(),
	db: withPGlite(
		postgresAdapter({
			pool: {
				connectionString: process.env['DATABASE_URL'] ?? 'postgres://localhost:5432/payload',
			},
		}),
		{ url: process.env['PAYLOAD_PGLITE_URL'] },
	),
	onInit: async (payload) => {
		const { totalDocs } = await payload.count({
			collection: 'users',
			where: { email: { equals: devUser.email } },
		})
		if (totalDocs > 0) {
			return
		}
		const author = await payload.create({ collection: 'users', data: devUser })
		for (const title of ['Hello from PGlite', 'Drafts and versions', 'Document locks']) {
			await payload.create({
				collection: 'posts',
				data: { title, author: author.id, _status: 'published' },
			})
		}
	},
	secret: process.env['PAYLOAD_SECRET'] ?? 'dev-secret-change-me',
	telemetry: false,
	typescript: { outputFile: path.resolve(dirname, 'payload-types.ts') },
})
