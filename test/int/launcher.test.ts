/**
 * @description The `payload-pglite` command run as a real process (from source, through tsx):
 * environment forwarding, exit codes, signals, the production guard and usage errors.
 */

import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, test } from 'vitest'

import { startPGlite } from '../../src/server.js'

const bin = fileURLToPath(new URL('../../src/bin.ts', import.meta.url))

/** @description Node's arguments to run the command from source with the given arguments. */
const launcher = (...args: readonly string[]): string[] => ['--import', 'tsx', bin, ...args]

/** @description The exit code `execFile` reports: 0 on success, the child's code otherwise. */
function exitCode(error: { readonly code?: unknown } | null): number {
	if (error === null) {
		return 0
	}
	return typeof error.code === 'number' ? error.code : 1
}

type Outcome = { readonly code: number; readonly stdout: string; readonly stderr: string }

/** @description Runs the command to completion and reports how it ended. */
const run = async (args: readonly string[], env: NodeJS.ProcessEnv): Promise<Outcome> =>
	new Promise<Outcome>((resolve) => {
		execFile(process.execPath, launcher(...args), { env }, (error, stdout, stderr) => {
			resolve({ code: exitCode(error), stdout, stderr })
		})
	})

const reopen = async (dataDir: string) => startPGlite({ dataDir })

describe('payload-pglite launcher', () => {
	test('gives the child the database URL under both names, keeps its exit code and releases the directory', async () => {
		// Given: a short-lived child command and checkout-local state.
		const root = await mkdtemp(join(tmpdir(), 'pglite-launcher-'))
		const dataDir = join(root, 'database')
		try {
			// When: the child receives both URL variables and deliberately exits with a nonzero status.
			const outcome = await run(
				[
					'--cwd',
					root,
					process.execPath,
					'-e',
					"process.exit(new URL(process.env.DATABASE_URL).hostname === '127.0.0.1' && process.env.PAYLOAD_PGLITE_URL === process.env.DATABASE_URL && process.cwd() === require('node:fs').realpathSync(process.argv[1]) ? 7 : 8)",
					root,
				],
				{ NODE_ENV: 'development', PAYLOAD_PGLITE_DATA_DIR: 'database' },
			)
			expect(outcome.code).toBe(7)
			// Then: the child's status is preserved and another owner can open the same database.
			await expect(access(join(dataDir, 'PG_VERSION'))).resolves.toBeUndefined()
			const database = await reopen(dataDir)
			await database.close()
			await expect(access(`${dataDir}.lock`)).rejects.toThrow('ENOENT')
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})

	test('forwards termination and closes the database after the child exits', async () => {
		// Given: a running child with a generated URL.
		const root = await mkdtemp(join(tmpdir(), 'pglite-signal-'))
		const child = spawn(
			process.execPath,
			launcher(
				process.execPath,
				'-e',
				'console.log(new URL(process.env.DATABASE_URL).hostname); setInterval(() => {}, 1000)',
			),
			{ env: { NODE_ENV: 'development', PAYLOAD_PGLITE_DATA_DIR: root } },
		)
		try {
			const output: readonly unknown[] = await once(child.stdout, 'data')
			const message = output[0]
			expect(String(message).trim()).toBe('127.0.0.1')
			// A second launcher on the same directory is refused while the first holds it
			const busy = await run([process.execPath, '-e', 'process.exit(0)'], {
				NODE_ENV: 'development',
				PAYLOAD_PGLITE_DATA_DIR: root,
			})
			expect(busy.code).toBe(1)
			expect(busy.stderr).toContain('Another process')
			// When: the launcher receives termination.
			const exited = once(child, 'exit')
			child.kill('SIGTERM')
			const exit: readonly unknown[] = await exited
			const code = exit[0]
			// Then: the signal reaches the child and persistent storage is unlocked.
			expect(code).toBe(143)
			const database = await reopen(root)
			await database.close()
		} finally {
			child.kill('SIGKILL')
			await rm(root, { recursive: true, force: true })
		}
	})

	test('refuses production use before creating database state', async () => {
		// Given: an accidental production invocation.
		const root = await mkdtemp(join(tmpdir(), 'pglite-production-'))
		const dataDir = join(root, 'database')
		try {
			// When: the launcher is called under production NODE_ENV.
			const outcome = await run([process.execPath, '-e', 'process.exit(0)'], {
				NODE_ENV: 'production',
				PAYLOAD_PGLITE_DATA_DIR: dataDir,
			})
			expect(outcome.code).toBe(1)
			expect(outcome.stderr).toContain('NODE_ENV=production')
			// Then: no embedded database was created.
			await expect(access(dataDir)).rejects.toThrow('ENOENT')
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})

	test('prints usage for --help, and fails with usage when no command is given', async () => {
		// Given / When: the command is asked for help, and called with nothing to run
		const help = await run(['--help'], { NODE_ENV: 'development' })
		const missing = await run(['--cwd', tmpdir()], { NODE_ENV: 'development' })
		// Then: help succeeds on stdout, the mistake fails on stderr, and neither starts a database
		expect(help.code).toBe(0)
		expect(help.stdout).toContain('Usage: payload-pglite')
		expect(missing.code).toBe(1)
		expect(missing.stderr).toContain('Usage: payload-pglite')
	})

	test('reports a command that cannot be run with exit code 127 and still releases the database', async () => {
		// Given: a command that does not exist
		const root = await mkdtemp(join(tmpdir(), 'pglite-missing-command-'))
		try {
			// When: the launcher tries to run it
			const outcome = await run(['--cwd', root, 'payload-pglite-no-such-command'], {
				NODE_ENV: 'development',
				PATH: process.env['PATH'],
			})
			// Then: the shell convention for "not found", and the directory is free again
			expect(outcome.code).toBe(127)
			expect(outcome.stderr).toContain('could not run')
			const database = await reopen(join(root, '.cache', 'pglite'))
			await database.close()
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})
})
