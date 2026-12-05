/**
 * @description The `payload-pglite` command: starts the checkout's database, runs one development
 * command with its URL, and owns the teardown.
 */

import { spawn } from 'node:child_process'
import { constants } from 'node:os'
import { resolve as resolvePath } from 'node:path'

import { startPGlite } from './server.js'

export const USAGE = `Usage: payload-pglite [--cwd <directory>] <command> [arguments...]

Starts an embedded PostgreSQL (PGlite) for development, then runs <command> with
PAYLOAD_PGLITE_URL and DATABASE_URL set to its loopback URL. The database lives in
PAYLOAD_PGLITE_DATA_DIR (default .cache/pglite), relative to --cwd.

Examples:
  payload-pglite next dev
  payload-pglite payload migrate:create
  payload-pglite --cwd apps/admin npm run dev

Refuses NODE_ENV=production: PGlite is for development, tests and CI.
`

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

/**
 * @description Starts the database, runs the child with its URL, forwards SIGINT, SIGTERM and
 * SIGHUP, kills a child that ignores them after ten seconds, closes the database once the child
 * has exited, and resolves to the child's exit code.
 */
export async function runWithPGlite(options: RunOptions): Promise<number> {
	const { cwd, command, args, dataDir, environment, stderr } = options
	let database
	try {
		database = await startPGlite({ dataDir: resolvePath(cwd, dataDir) })
	} catch (error) {
		stderr(
			`payload-pglite: ${error instanceof Error ? error.message : 'the database failed to start.'}\n`,
		)
		return 1
	}
	let termination: NodeJS.Timeout | undefined
	const child = spawn(command, args, {
		stdio: 'inherit',
		cwd,
		// The generated URL overrides any shared development database setting.
		env: { ...environment, DATABASE_URL: database.url, PAYLOAD_PGLITE_URL: database.url },
	})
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
		await database.close()
	}
}
