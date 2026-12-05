/** @description The schema the migrations describe: articles with tags. */

import type { CollectionConfig } from 'payload'

export const Articles: CollectionConfig = {
	slug: 'articles',
	fields: [
		{ name: 'title', type: 'text', required: true },
		{ name: 'tags', type: 'text', hasMany: true },
	],
}

/** @description The next release adds a field: a schema change that needs a new migration. */
export const ArticlesWithSummary: CollectionConfig = {
	...Articles,
	fields: [...Articles.fields, { name: 'summary', type: 'textarea' }],
}
