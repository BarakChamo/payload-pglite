/**
 * @description The `payload-pglite` command run as a real process (from source, through tsx):
 * environment forwarding, exit codes, signals, the production guard and usage errors.
 */

import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import lockfile from 'proper-lockfile'
import { describe, expect, test } from 'vitest'

import { OWNER_FILE, ownerRecord } from '../../src/owner.js'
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

const repository = fileURLToPath(new URL('../..', import.meta.url))

/** @description A child that prints both URL variables as JSON. */
const printURLs = [
	process.execPath,
	'-e',
	'console.log(JSON.stringify({ database: process.env.DATABASE_URL ?? null, pglite: process.env.PAYLOAD_PGLITE_URL ?? null }))',
]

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

	// @lat: [[tests#Command#Forwards termination and closes the database after]]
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
			// A second launcher on the same directory joins the first one's database
			const joined = await run([process.execPath, '-e', 'process.exit(0)'], {
				NODE_ENV: 'development',
				PAYLOAD_PGLITE_DATA_DIR: root,
			})
			expect(joined.code).toBe(0)
			expect(joined.stderr).toContain('using the database already open in process')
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

	// @lat: [[tests#Command#Refuses production]]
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
			expect(outcome.stderr).toContain('PAYLOAD_PGLITE=off')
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

	// @lat: [[tests#Command#Runs untouched when switched off]]
	test('runs the command untouched with PAYLOAD_PGLITE=off, even in production', async () => {
		// Given: a deployed environment with its own database
		const root = await mkdtemp(join(tmpdir(), 'pglite-off-'))
		try {
			// When: the same script runs there with PGlite switched off
			const outcome = await run(['--cwd', root, ...printURLs], {
				NODE_ENV: 'production',
				PAYLOAD_PGLITE: 'off',
				DATABASE_URL: 'postgres://staging.example.com/app',
			})
			// Then: the child keeps its own database, and no PGlite state was created
			expect(outcome.code).toBe(0)
			expect(JSON.parse(outcome.stdout)).toStrictEqual({
				database: 'postgres://staging.example.com/app',
				pglite: null,
			})
			expect(outcome.stderr).toContain('PAYLOAD_PGLITE=off')
			await expect(access(join(root, '.cache'))).rejects.toThrow('ENOENT')
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})

	// @lat: [[tests#Command#Reuses an enclosing command's database]]
	test('reuses the database of an enclosing payload-pglite instead of starting another', async () => {
		// Given: a command run inside another payload-pglite (a root script calling an app's script)
		const root = await mkdtemp(join(tmpdir(), 'pglite-nested-'))
		const outer = 'postgresql://postgres:postgres@127.0.0.1:5999/postgres?sslmode=disable'
		try {
			// When: the inner payload-pglite runs its command
			const outcome = await run(['--cwd', root, ...printURLs], {
				NODE_ENV: 'development',
				PAYLOAD_PGLITE_URL: outer,
				DATABASE_URL: 'postgres://elsewhere/app',
			})
			// Then: the child gets the outer database under both names, and nothing new started
			expect(outcome.code).toBe(0)
			expect(JSON.parse(outcome.stdout)).toStrictEqual({ database: outer, pglite: outer })
			await expect(access(join(root, '.cache'))).rejects.toThrow('ENOENT')
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})

	// @lat: [[tests#Command#Waits for a holder that is still starting]]
	test('waits for a holder that has the lock but has not recorded itself yet, then joins it', async () => {
		// Given: a directory locked by a process still starting: no owner record yet
		const root = await mkdtemp(join(tmpdir(), 'pglite-starting-'))
		const running = await startPGlite()
		const release = await lockfile.lock(root, { retries: 0 })
		try {
			// When: a command starts on it, and the holder records itself a second later
			const outcome = run(['--cwd', root, ...printURLs], {
				NODE_ENV: 'development',
				PAYLOAD_PGLITE_DATA_DIR: root,
			})
			await delay(1000)
			await writeFile(join(root, OWNER_FILE), ownerRecord(running.url))
			const { code, stdout, stderr } = await outcome
			// Then: it waited instead of failing, and runs on the holder's database
			expect(stderr).toContain('waiting for it')
			expect(code).toBe(0)
			expect(JSON.parse(stdout)).toStrictEqual({ database: running.url, pglite: running.url })
		} finally {
			await release()
			await running.close()
			await rm(root, { recursive: true, force: true })
		}
	})

	// @lat: [[tests#Command#Joins a database another process has open]]
	test('joins a database another process has open, and both keep working', async () => {
		// Given: a running database with data and a connected client, as a dev server has
		const root = await mkdtemp(join(tmpdir(), 'pglite-join-'))
		const running = await startPGlite({ dataDir: root })
		const { Pool } = await import('pg')
		const devServer = new Pool({ connectionString: running.url, max: 1 })
		try {
			await devServer.query('CREATE TABLE seeded (name text)')
			// When: a seed script runs through the command on the same directory
			const outcome = await run(
				[
					'--cwd',
					repository,
					process.execPath,
					'-e',
					"const { Client } = require('pg'); const c = new Client(process.env.DATABASE_URL); c.connect().then(() => c.query(\"INSERT INTO seeded VALUES ('from the seed') RETURNING name\")).then((r) => { console.log(r.rows[0].name); return c.end() })",
				],
				{ NODE_ENV: 'development', PAYLOAD_PGLITE_DATA_DIR: root, PATH: process.env['PATH'] },
			)
			// Then: the seed wrote to the running database, which the dev server still reads
			expect(outcome.stderr).toContain(`process ${String(process.pid)}`)
			expect(outcome.code).toBe(0)
			expect(outcome.stdout.trim()).toBe('from the seed')
			const rows = await devServer.query('SELECT name FROM seeded')
			expect(rows.rows).toStrictEqual([{ name: 'from the seed' }])
		} finally {
			await devServer.end()
			await running.close()
			await rm(root, { recursive: true, force: true })
		}
	})
})
