/**
 * @description Runs one embedded PostgreSQL: PGlite, behind a loopback socket that Payload's
 * Postgres adapters connect to like any server. The engine loads only when a database starts.
 */

import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

import type { PGlite } from '@electric-sql/pglite'
import type { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import lockfile from 'proper-lockfile'

/** @description Why a database could not start. */
export type PGliteStartErrorCode = 'INVALID_DIRECTORY' | 'DATABASE_BUSY' | 'DATABASE_UNAVAILABLE'

/**
 * @description Thrown by {@link startPGlite}. `DATABASE_BUSY` means another process holds the
 * directory: one directory never gets a second writer. The message is safe to show; the underlying
 * failure, when there is one, is the `cause`.
 */
export class PGliteStartError extends Error {
	public override readonly name = 'PGliteStartError'
	public readonly code: PGliteStartErrorCode

	public constructor(code: PGliteStartErrorCode, message: string, options?: ErrorOptions) {
		super(message, options)
		this.code = code
	}
}

/** @description Options for {@link startPGlite}. */
export type StartPGliteOptions = {
	/**
	 * @description Where the database files live. Created if missing, kept after `close`, and leased
	 * to this process while it runs. Omit it for an in-memory database that disappears on `close`,
	 * which suits a test suite.
	 */
	readonly dataDir?: string | undefined
}

/** @description A running database. Close it after its clients have disconnected. */
export type RunningPGlite = {
	/** @description Loopback URL with an OS-assigned port. Pass it to `withPGlite` or `pglitePlugin`. */
	readonly url: string
	/** @description Stops the socket, flushes the data and releases the lease. Safe to call twice. */
	readonly close: () => Promise<void>
}

type Resources = {
	readonly server: PGLiteSocketServer | undefined
	readonly db: PGlite | undefined
	readonly release: (() => Promise<void>) | undefined
}

async function closeResources({ server, db, release }: Resources): Promise<void> {
	try {
		await server?.stop()
	} finally {
		try {
			await db?.close()
		} finally {
			await release?.()
		}
	}
}

function startFailure(error: unknown): PGliteStartError {
	if (error instanceof Error && 'code' in error && error.code === 'ELOCKED') {
		return new PGliteStartError(
			'DATABASE_BUSY',
			'Another process is using this PGlite directory. Stop it, or use another directory.',
			{ cause: error },
		)
	}
	return new PGliteStartError('DATABASE_UNAVAILABLE', 'The PGlite database could not be started.', {
		cause: error,
	})
}

/**
 * @description Starts a PGlite database on `127.0.0.1` with an OS-assigned port, persistent in
 * `dataDir` or in memory without one.
 *
 * The socket serves one connection at a time, because the upstream bridge mixes up protocol
 * messages across concurrent connections; `withPGlite` holds Payload's pool to one. Installs no
 * process hooks and reads no environment.
 *
 * @example
 * 	const database = await startPGlite({ dataDir: '.cache/pglite' })
 * 	// … withPGlite(adapter, { url: database.url }) …
 * 	await database.close()
 *
 * @throws { PGliteStartError } `INVALID_DIRECTORY` for an empty `dataDir`, `DATABASE_BUSY` when
 *   another process holds the directory, `DATABASE_UNAVAILABLE` when the engine or socket fails.
 */
export async function startPGlite(options: StartPGliteOptions = {}): Promise<RunningPGlite> {
	const requested = options.dataDir?.trim()
	if (requested === '') {
		throw new PGliteStartError(
			'INVALID_DIRECTORY',
			'startPGlite: dataDir is empty. Pass a directory, or omit it for an in-memory database.',
		)
	}
	const dataDir = requested === undefined ? undefined : resolve(requested)
	let release: (() => Promise<void>) | undefined
	let db: PGlite | undefined
	let server: PGLiteSocketServer | undefined
	try {
		if (dataDir !== undefined) {
			await mkdir(dataDir, { recursive: true })
			release = await lockfile.lock(dataDir, { retries: 0 })
		}
		const [{ PGlite }, { PGLiteSocketServer }] = await Promise.all([
			import('@electric-sql/pglite'),
			import('@electric-sql/pglite-socket'),
		])
		db = await PGlite.create(dataDir)
		server = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 0, maxConnections: 1 })
		await server.start()
	} catch (error) {
		await closeResources({ server, db, release })
		throw startFailure(error)
	}
	const resources = { server, db, release }
	let closing: Promise<void> | undefined
	return {
		url: `postgresql://postgres:postgres@${server.getServerConn()}/postgres?sslmode=disable`,
		close: async () => {
			closing ??= closeResources(resources)
			return closing
		},
	}
}
