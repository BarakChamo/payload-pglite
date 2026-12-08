/**
 * @description The `payload-pglite` command: starts the checkout's database (or finds the one
 * already running), runs one development command with its URL, and owns the teardown.
 */

import { spawn } from 'node:child_process'
import { constants } from 'node:os'
import { resolve as resolvePath } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { PGliteStartError, startPGlite } from './server.js'
import type { PGliteOwner, RunningPGlite } from './server.js'

export const USAGE = `Usage: payload-pglite [--cwd <directory>] <command> [arguments...]

Starts an embedded PostgreSQL (PGlite) for development, then runs <command> with
PAYLOAD_PGLITE_URL and DATABASE_URL set to its loopback URL. The database lives in
PAYLOAD_PGLITE_DATA_DIR (default .cache/pglite), relative to --cwd.

If another payload-pglite already has that database open (a dev server), <command>
joins it instead: run seeds and migrations while the dev server is up. Inside
another payload-pglite command (PAYLOAD_PGLITE_URL already set), <command> runs on
that database.

Examples:
  payload-pglite next dev
  payload-pglite payload migrate:create
  payload-pglite --cwd apps/admin npm run dev

PAYLOAD_PGLITE=off runs <command> untouched, without PGlite: set it where the same
script runs against a real database (staging, a deploy, CI with Postgres).

Refuses NODE_ENV=production, unless PAYLOAD_PGLITE=off: PGlite is for development,
tests and CI.
`

/**
 * @description How long to wait for a busy directory's holder to record itself: it takes the lock
 * first and writes its owner record only once its database is up, which takes a few seconds.
 */
const OWNER_WAIT_MS = 30_000

/** @description What the command line asked for. */
export type Invocation =
	| {
			readonly kind: 'run'
			readonly cwd: string
			readonly command: string
			readonly args: readonly string[]
	  }
	| { readonly kind: 'help' }
	| { readonly kind: 'invalid' }

/** @description Reads `[--cwd <directory>] <command> [arguments...]`, or `--help`. */
export function parseInvocation(argv: readonly string[], workingDirectory: string): Invocation {
	const [first] = argv
	if (first === '--help' || first === '-h') {
		return { kind: 'help' }
	}
	const hasCwd = first === '--cwd'
	const cwd = hasCwd ? argv[1] : workingDirectory
	const [command, ...args] = argv.slice(hasCwd ? 2 : 0)
	if (cwd === undefined || cwd === '' || command === undefined || command === '') {
		return { kind: 'invalid' }
	}
	return { kind: 'run', cwd: resolvePath(workingDirectory, cwd), command, args }
}

/** @description The exit code a shell reports for a child that ended by a signal. */
function signalExitCode(signal: NodeJS.Signals | null): number {
	const number = signal === null ? undefined : constants.signals[signal]
	return number === undefined ? 1 : 128 + number
}

type RunOptions = {
	readonly cwd: string
	readonly command: string
	readonly args: readonly string[]
	readonly dataDir: string
	readonly environment: Readonly<NodeJS.ProcessEnv>
	readonly stderr: (text: string) => void
}

type ChildOptions = Pick<RunOptions, 'cwd' | 'command' | 'args' | 'stderr'> & {
	readonly env: NodeJS.ProcessEnv
}

/**
 * @description Runs the child, forwards SIGINT, SIGTERM and SIGHUP, kills a child that ignores them
 * after ten seconds, and resolves to the child's exit code.
 */
async function runChild({ cwd, command, args, env, stderr }: ChildOptions): Promise<number> {
	let termination: NodeJS.Timeout | undefined
	const child = spawn(command, args, { stdio: 'inherit', cwd, env })
	const forward = (signal: NodeJS.Signals) => {
		child.kill(signal)
		termination ??= setTimeout(() => {
			child.kill('SIGKILL')
		}, 10_000)
		termination.unref()
	}
	const interrupt = () => {
		forward('SIGINT')
	}
	const terminate = () => {
		forward('SIGTERM')
	}
	const hangup = () => {
		forward('SIGHUP')
	}
	process.once('SIGINT', interrupt)
	process.once('SIGTERM', terminate)
	process.once('SIGHUP', hangup)
	try {
		return await new Promise<number>((resolve, reject) => {
			child.once('error', reject)
			child.once('exit', (code, signal) => {
				resolve(code ?? signalExitCode(signal))
			})
		})
	} catch {
		stderr(`payload-pglite: could not run "${command}".\n`)
		return 127
	} finally {
		clearTimeout(termination)
		process.removeListener('SIGINT', interrupt)
		process.removeListener('SIGTERM', terminate)
		process.removeListener('SIGHUP', hangup)
	}
}

/**
 * @description Starts the directory's database, or finds the process that holds it. A holder takes
 * the lock first and records itself only once its database is up, so a busy directory with no
 * record yet is waited on, for up to {@link OWNER_WAIT_MS}. Undefined after reporting a failure.
 */
async function startOrFind(
	dataDir: string,
	stderr: (text: string) => void,
): Promise<{ readonly database: RunningPGlite } | { readonly owner: PGliteOwner } | undefined> {
	const waitUntil = Date.now() + OWNER_WAIT_MS
	let waiting = false
	for (;;) {
		try {
			return { database: await startPGlite({ dataDir }) }
		} catch (error) {
			if (error instanceof PGliteStartError && error.owner !== undefined) {
				return { owner: error.owner }
			}
			const starting =
				error instanceof PGliteStartError &&
				error.code === 'DATABASE_BUSY' &&
				Date.now() < waitUntil
			if (!starting) {
				stderr(
					`payload-pglite: ${error instanceof Error ? error.message : 'the database failed to start.'}\n`,
				)
				return undefined
			}
			if (!waiting) {
				waiting = true
				stderr('payload-pglite: the database is starting in another process; waiting for it.\n')
			}
			await delay(250)
		}
	}
}

/** @description The child's environment, pointed at `url`. */
function withURL(environment: Readonly<NodeJS.ProcessEnv>, url: string): NodeJS.ProcessEnv {
	// The PGlite URL overrides any shared development database setting.
	return { ...environment, DATABASE_URL: url, PAYLOAD_PGLITE_URL: url }
}

/**
 * @description Runs the command on the right database and resolves to its exit code:
 *
 * - `PAYLOAD_PGLITE=off`: untouched, without PGlite, in any environment.
 * - `NODE_ENV=production`: refused.
 * - `PAYLOAD_PGLITE_URL` already set (inside another `payload-pglite`): on that database.
 * - The directory held by a running `payload-pglite` or `startPGlite`: on its database, once its
 *   holder has recorded itself (waiting up to {@link OWNER_WAIT_MS} for one still starting).
 * - Otherwise: starts the database, and closes it once the child has exited.
 */
export async function runWithPGlite(options: RunOptions): Promise<number> {
	const { cwd, command, args, dataDir, environment, stderr } = options
	const child = { cwd, command, args, stderr }
	if (environment['PAYLOAD_PGLITE']?.trim().toLowerCase() === 'off') {
		stderr(`payload-pglite: PAYLOAD_PGLITE=off, running "${command}" without PGlite.\n`)
		return runChild({ ...child, env: { ...environment } })
	}
	if (environment.NODE_ENV === 'production') {
		stderr(
			'payload-pglite: refusing to run with NODE_ENV=production. PGlite is for development, ' +
				'tests and CI; set PAYLOAD_PGLITE=off to run the command without it.\n',
		)
		return 1
	}
	const outer = environment['PAYLOAD_PGLITE_URL']?.trim()
	if (outer !== undefined && outer !== '') {
		return runChild({ ...child, env: withURL(environment, outer) })
	}
	const started = await startOrFind(resolvePath(cwd, dataDir), stderr)
	if (started === undefined) {
		return 1
	}
	if ('owner' in started) {
		const { pid, command: holder, url } = started.owner
		stderr(
			`payload-pglite: using the database already open in process ${String(pid)} (${holder}).\n`,
		)
		return runChild({ ...child, env: withURL(environment, url) })
	}
	const { database } = started
	try {
		return await runChild({ ...child, env: withURL(environment, database.url) })
	} finally {
		await database.close()
	}
}
