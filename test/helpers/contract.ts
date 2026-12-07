/**
 * @description The Payload contract suite's fixture: the collections it runs on, the two adapter
 * forms, and transaction helpers that work on Payload 3 and 4 alike.
 */

import { postgresAdapter } from '@payloadcms/db-postgres'
import { vercelPostgresAdapter } from '@payloadcms/db-vercel-postgres'
import type {
	CollectionAfterChangeHook,
	CollectionConfig,
	DatabaseAdapterObj,
	Payload,
	PayloadRequest,
} from 'payload'

/** @description Deliberately remote: the wrapper must route the adapter to PGlite regardless. */
const CONFIGURED_URL = 'postgres://app@db.example.invalid:5432/app'
// Long enough for 20 queued requests on a loaded CI runner, short enough for the forgotten-req case.
export const WAIT_TIMEOUT_MS = 5000

/** @description Open access: the suite tests the database contract, not access control. */
const access = { create: () => true, read: () => true, update: () => true, delete: () => true }

/** @description Fresh per config: buildConfig adds its own collections to the array it is given. */
export const collections = (): CollectionConfig[] => [
	{ slug: 'users', auth: true, access, fields: [] },
	{ slug: 'audits', access, fields: [{ name: 'note', type: 'text', required: true }] },
	{
		slug: 'posts',
		access,
		versions: { drafts: true },
		fields: [
			{ name: 'title', type: 'text', required: true },
			{ name: 'author', type: 'relationship', relationTo: 'users' },
		],
		hooks: {
			afterChange: [
				(async ({ doc, operation, req }) => {
					if (operation !== 'create') {
						return doc
					}
					// A nested call that passes req joins the request's transaction on the one connection.
					await req.payload.create({
						collection: 'audits',
						data: { note: `created ${doc.title}` },
						req,
					})
					if (doc.title === 'rejected') {
						throw new Error('rejected by hook')
					}
					return doc
				}) satisfies CollectionAfterChangeHook<{
					readonly id: number | string
					readonly title: string
				}>,
			],
		},
	},
]

export const adapters: readonly {
	readonly name: string
	readonly form: 'wrapper' | 'plugin'
	readonly adapter: () => DatabaseAdapterObj
}[] = [
	{
		name: '@payloadcms/db-postgres',
		form: 'wrapper',
		adapter: () => postgresAdapter({ pool: { connectionString: CONFIGURED_URL } }),
	},
	{
		name: '@payloadcms/db-vercel-postgres',
		form: 'plugin',
		adapter: () => vercelPostgresAdapter({ pool: { connectionString: CONFIGURED_URL } }),
	},
]

export function errorChain(error: unknown): readonly unknown[] {
	const chain: unknown[] = []
	let current = error
	// Bounded: real cause chains here are two or three deep.
	for (let depth = 0; depth < 10 && current !== undefined; depth += 1) {
		chain.push(current)
		current = current instanceof Error ? current.cause : undefined
	}
	return chain
}

/**
 * @description Opens a transaction on the adapter and returns the partial request that carries it;
 * Payload 3 and 4 both accept it in the Local API. Payload 4 no longer exports createLocalReq.
 */
export async function openTransaction(payload: Payload): Promise<Partial<PayloadRequest>> {
	const transactionID = await payload.db.beginTransaction()
	if (transactionID === null) {
		throw new Error('the adapter opened no transaction')
	}
	return { transactionID }
}

export async function rollBack(payload: Payload, req: Partial<PayloadRequest>): Promise<void> {
	if (req.transactionID !== undefined) {
		await payload.db.rollbackTransaction(await req.transactionID)
	}
}

export async function rejection(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise
	} catch (error) {
		return error
	}
	throw new Error('expected the operation to fail')
}
