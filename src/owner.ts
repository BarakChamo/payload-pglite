/**
 * @description The owner record: a file in a persistent database's directory that names the process
 * holding it and its URL, so another process can explain a busy directory or join the database.
 */

import { readFile } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'

/** @description The file, inside the data directory, that names the process holding it. */
export const OWNER_FILE = '.payload-pglite.json'

/** @description The process that holds a data directory, as it recorded itself. */
export type PGliteOwner = {
	/** @description Its process id. */
	readonly pid: number
	/** @description The command it was started with, such as `payload-pglite next dev`. */
	readonly command: string
	/** @description When it started the database, as an ISO 8601 time. */
	readonly startedAt: string
	/** @description Its database's loopback URL, which other processes on this machine can use. */
	readonly url: string
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		// EPERM: alive, but another user's.
		return error instanceof Error && 'code' in error && error.code === 'EPERM'
	}
}

/** @description The running process that recorded itself as the directory's holder, if any. */
export async function readOwner(dataDir: string): Promise<PGliteOwner | undefined> {
	try {
		const owner: unknown = JSON.parse(await readFile(join(dataDir, OWNER_FILE), 'utf8'))
		if (
			typeof owner === 'object' &&
			owner !== null &&
			'pid' in owner &&
			typeof owner.pid === 'number' &&
			'command' in owner &&
			typeof owner.command === 'string' &&
			'startedAt' in owner &&
			typeof owner.startedAt === 'string' &&
			'url' in owner &&
			typeof owner.url === 'string' &&
			isAlive(owner.pid)
		) {
			const { pid, command, startedAt, url } = owner
			return { pid, command, startedAt, url }
		}
	} catch {
		// No owner file (an older holder, or one that crashed), or an unreadable one.
	}
	return undefined
}

/** @description This process's owner record for a database at `url`, as the file holds it. */
export function ownerRecord(url: string): string {
	const [, script = process.execPath, ...args] = process.argv
	// Readable over exact: `payload-pglite next dev`, not two absolute paths.
	const name = /^bin\.[jt]s$/u.test(basename(script)) ? 'payload-pglite' : basename(script)
	const command = [name, ...args.map((arg) => (isAbsolute(arg) ? basename(arg) : arg))].join(' ')
	const owner: PGliteOwner = {
		pid: process.pid,
		command,
		startedAt: new Date().toISOString(),
		url,
	}
	return `${JSON.stringify(owner, null, '\t')}\n`
}
