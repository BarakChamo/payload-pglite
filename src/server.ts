/**
 * @description Runs one embedded PostgreSQL: PGlite, behind a loopback socket that Payload's
 * Postgres adapters connect to like any server. The engine loads only when a database starts.
 */

import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import type { PGlite } from '@electric-sql/pglite'
import type { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import lockfile from 'proper-lockfile'

import { COPY_FROM_STDIN_REFUSED, isCopyFromStdin } from './copy.js'
import { SessionGate } from './gate.js'
import { OWNER_FILE, ownerRecord, readOwner } from './owner.js'
import type { PGliteOwner } from './owner.js'
import { startSessionProxy } from './session.js'
import type { SessionProxy } from './session.js'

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
	/**
	 * @description With `DATABASE_BUSY`: the running process that holds the directory, when it
	 * recorded itself (payload-pglite 0.2 or later). Its `url` reaches the running database.
	 */
	public readonly owner: PGliteOwner | undefined

	public constructor(
		code: PGliteStartErrorCode,
		message: string,
		options?: ErrorOptions & { readonly owner?: PGliteOwner | undefined },
	) {
		super(message, options)
		this.code = code
		this.owner = options?.owner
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

/** @description What {@link RunningPGlite.query} resolves to. */
export type PGliteQueryResult<Row> = {
	readonly rows: Row[]
	/** @description Rows inserted, updated or deleted, for those statements. */
	readonly affectedRows?: number | undefined
}

/** @description A running database. Close it after its clients have disconnected. */
export type RunningPGlite = {
	/**
	 * @description Loopback URL with an OS-assigned port. Pass it to `withPGlite` or `pglitePlugin`.
	 * Any number of clients can connect; they take turns on PGlite's single session, one
	 * transaction or request at a time.
	 */
	readonly url: string
	/**
	 * @description Runs one statement, with `$1`-style parameters, in this process: no connection
	 * needed. Waits for its turn behind the connected clients.
	 *
	 * @throws { Error } When a transaction is open: the statement would wait for it.
	 */
	readonly query: <Row = Record<string, unknown>>(
		sql: string,
		params?: readonly unknown[],
	) => Promise<PGliteQueryResult<Row>>
	/**
	 * @description Runs one or more statements without parameters, like `query`. A transaction must
	 * begin and end within the call.
	 *
	 * @throws { Error } When a transaction is open, or the statements leave one open (it is rolled
	 *   back).
	 */
	readonly exec: (sql: string) => Promise<void>
	/** @description Stops the socket, flushes the data and releases the lease. Safe to call twice. */
	readonly close: () => Promise<void>
}

type Resources = {
	readonly proxy: SessionProxy | undefined
	readonly server: PGLiteSocketServer | undefined
	readonly db: PGlite | undefined
	readonly ownerFile: string | undefined
	readonly release: (() => Promise<void>) | undefined
}

async function closeResources({ proxy, server, db, ownerFile, release }: Resources): Promise<void> {
	try {
		await proxy?.close()
		await server?.stop()
	} finally {
		try {
			await db?.close()
		} finally {
			try {
				if (ownerFile !== undefined) {
					await rm(ownerFile, { force: true })
				}
			} finally {
				await release?.()
			}
		}
	}
}

/** @description Rolls back a transaction left open, and says whether there was one. */
async function rollBackIfOpen(engine: PGlite): Promise<boolean> {
	if (!engine.isInTransaction()) {
		return false
	}
	await engine.exec('ROLLBACK')
	return true
}

async function startFailure(
	error: unknown,
	dataDir: string | undefined,
): Promise<PGliteStartError> {
	if (error instanceof Error && 'code' in error && error.code === 'ELOCKED') {
		const owner = dataDir === undefined ? undefined : await readOwner(dataDir)
		const holder =
			owner === undefined
				? 'Another process'
				: `Process ${String(owner.pid)} (${owner.command}, started ${owner.startedAt})`
		return new PGliteStartError(
			'DATABASE_BUSY',
			`${holder} is using this PGlite directory. Stop it, or use another directory.`,
			{ cause: error, owner },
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
 * Clients take turns on PGlite's single session: one holds it from its first request until it is
 * idle again (no transaction open, every request answered), and the next waits. `withPGlite` holds
 * Payload's pool to one connection. With a `dataDir`, records this process in
 * `<dataDir>/.payload-pglite.json` so a second process can find it. Installs no process hooks and
 * reads no environment.
 *
 * @example
 * 	const database = await startPGlite({ dataDir: '.cache/pglite' })
 * 	// … withPGlite(adapter, { url: database.url }) …
 * 	await database.close()
 *
 * @throws { PGliteStartError } `INVALID_DIRECTORY` for an empty `dataDir`, `DATABASE_BUSY` when
 *   another process holds the directory (its `owner` names it), `DATABASE_UNAVAILABLE` when the
 *   engine or socket fails.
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
	let proxy: SessionProxy | undefined
	let ownerFile: string | undefined
	let url: string
	const gate = new SessionGate()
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
		// Shortcut: the proxy is the bridge's only client and serializes sessions, so this limit is only
		// a ceiling on simultaneous connections; raise it if a tool ever needs more.
		server = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 0, maxConnections: 1000 })
		await server.start()
		const [, port] = server.getServerConn().split(':')
		proxy = await startSessionProxy({ host: '127.0.0.1', port: Number(port) }, gate)
		// A tag per database, so a URL is never reused for a different one even when a port is.
		url = `postgresql://postgres:postgres@${proxy.address}/postgres?sslmode=disable&application_name=payload-pglite-${randomUUID().slice(0, 8)}`
		if (dataDir !== undefined) {
			ownerFile = join(dataDir, OWNER_FILE)
			await writeFile(ownerFile, ownerRecord(url))
		}
	} catch (error) {
		await closeResources({ proxy, server, db, ownerFile, release })
		throw await startFailure(error, dataDir)
	}
	const engine = db
	const resources = { proxy, server, db, ownerFile, release }
	let closing: Promise<void> | undefined
	const inTurn = async <T>(sql: string, task: () => Promise<T>): Promise<T> => {
		// In-process, PGlite would block the whole Node.js process, not only the database.
		if (isCopyFromStdin(sql)) {
			throw new Error(COPY_FROM_STDIN_REFUSED)
		}
		// Checked before waiting: the caller's own open transaction would hold the turn forever.
		if (engine.isInTransaction()) {
			throw new Error(
				'startPGlite: a transaction is open, so this statement would wait for it. Commit or roll ' +
					'it back first, or run the statement through that transaction.',
			)
		}
		return gate.run(async () => {
			let result: T
			try {
				result = await task()
			} catch (error) {
				await rollBackIfOpen(engine)
				throw error
			}
			if (await rollBackIfOpen(engine)) {
				throw new Error(
					'startPGlite: the statements left a transaction open, so it was rolled back. Open and ' +
						'close a transaction within one exec call.',
				)
			}
			return result
		})
	}
	return {
		url,
		query: async (sql, params = []) =>
			inTurn(sql, async () => {
				const { rows, affectedRows } = await engine.query(sql, [...params])
				// The caller names the row type, as with any SQL client.
				return { rows: rows as never[], affectedRows }
			}),
		exec: async (sql) =>
			inTurn(sql, async () => {
				await engine.exec(sql)
			}),
		close: async () => {
			closing ??= closeResources(resources)
			return closing
		},
	}
}

export type { PGliteOwner } from './owner.js'
