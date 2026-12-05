/**
 * @description The collections the integration suites, the dev app and the e2e tests run on: an auth
 * collection, an audit log, and posts with drafts, a relationship, and a hook that writes through
 * `req`.
 */

import type { CollectionAfterChangeHook, CollectionConfig } from 'payload'

/** @description Open access: the suites test the database contract, not access control. */
const access = { create: () => true, read: () => true, update: () => true, delete: () => true }

type Post = { readonly id: number | string; readonly title: string }

/**
 * @description Records every created post in `audits` through `req`, so the write joins the
 * request's transaction on the one connection. A post titled `rejected` then fails, which must roll
 * both writes back.
 */
const auditCreate: CollectionAfterChangeHook<Post> = async ({ doc, operation, req }) => {
	if (operation !== 'create') {
		return doc
	}
	await req.payload.create({ collection: 'audits', data: { note: `created ${doc.title}` }, req })
	if (doc.title === 'rejected') {
		throw new Error('rejected by hook')
	}
	return doc
}

/** @description Fresh per config: `buildConfig` adds its own collections to the array it is given. */
export const collections = (): CollectionConfig[] => [
	{ slug: 'users', auth: true, access, admin: { useAsTitle: 'email' }, fields: [] },
	{
		slug: 'audits',
		access,
		admin: { useAsTitle: 'note' },
		fields: [{ name: 'note', type: 'text', required: true }],
	},
	{
		slug: 'posts',
		access,
		admin: { useAsTitle: 'title', defaultColumns: ['title', 'author', '_status'] },
		versions: { drafts: true },
		fields: [
			{ name: 'title', type: 'text', required: true },
			{ name: 'author', type: 'relationship', relationTo: 'users' },
		],
		hooks: { afterChange: [auditCreate] },
	},
]
