/**
 * @description Comments with moderation: a comment with a blocked word is flagged, and the
 * moderation log records why, in the same transaction.
 */

import type { CollectionBeforeChangeHook, CollectionConfig } from 'payload'

const BLOCKED_WORDS: readonly string[] = ['spam', 'scam']

type Comment = {
	readonly id: number | string
	readonly body: string
	readonly status: 'visible' | 'flagged'
}

/** @description Flags a comment with a blocked word and logs it, joining the request's transaction. */
const moderate: CollectionBeforeChangeHook<Comment> = async ({ data, req }) => {
	const word = BLOCKED_WORDS.find((blocked) => data.body?.toLowerCase().includes(blocked))
	if (word === undefined) {
		return { ...data, status: 'visible' }
	}
	await req.payload.create({
		collection: 'moderation-log',
		data: { reason: `blocked word "${word}"` },
		overrideAccess: true,
		req,
	})
	return { ...data, status: 'flagged' }
}

export const Comments: CollectionConfig = {
	slug: 'comments',
	access: { create: () => true, read: () => true },
	fields: [
		{ name: 'body', type: 'textarea', required: true },
		{
			name: 'status',
			type: 'select',
			options: ['visible', 'flagged'],
			defaultValue: 'visible',
		},
	],
	hooks: { beforeChange: [moderate] },
}

export const ModerationLog: CollectionConfig = {
	slug: 'moderation-log',
	fields: [{ name: 'reason', type: 'text', required: true }],
}
