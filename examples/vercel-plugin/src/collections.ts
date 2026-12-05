/**
 * @description A docs site: editors sign in and write pages as drafts; the public reads only what
 * is published.
 */

import type { Access, CollectionConfig } from 'payload'

/** @description Signed-in editors see drafts; everyone else sees published pages only. */
const publishedOrEditor: Access = ({ req }) =>
	req.user ? true : { _status: { equals: 'published' } }

const editorsOnly: Access = ({ req }) => Boolean(req.user)

export const Editors: CollectionConfig = {
	slug: 'editors',
	auth: true,
	admin: { useAsTitle: 'email' },
	fields: [{ name: 'name', type: 'text' }],
}

export const Pages: CollectionConfig = {
	slug: 'pages',
	admin: { useAsTitle: 'title' },
	access: {
		read: publishedOrEditor,
		create: editorsOnly,
		update: editorsOnly,
		delete: editorsOnly,
	},
	versions: { drafts: true, maxPerDoc: 20 },
	fields: [
		{ name: 'title', type: 'text', required: true },
		{ name: 'slug', type: 'text', required: true, unique: true, index: true },
		{ name: 'body', type: 'textarea' },
	],
}
