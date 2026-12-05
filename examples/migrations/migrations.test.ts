/**
 * @description The migration workflow, run exactly as a developer runs it: the Payload CLI under the
 * `payload-pglite` command, on a copy of this example. Generate the first migration, apply it,
 * change the schema, generate and apply the difference, then confirm nothing is left to generate,
 * all on the Postgres engine production runs, with `push: false`.
 */

import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { postgresAdapter } from '@payloadcms/db-postgres'
import { buildConfig, getPayload } from 'payload'
import { withPGlite } from 'payload-pglite'
import { startPGlite } from 'payload-pglite/server'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { ArticlesWithSummary } from './src/collections.js'

const root = fileURLToPath(new URL('../..', import.meta.url))
const bin = (name: string) => join(root, 'node_modules', '.bin', name)

describe('migrations through the CLI', () => {
	let project: string

	/** @description `payload-pglite payload <args>` in the copy, as a developer types it. */
	const payloadCLI = async (...args: readonly string[]) =>
		new Promise<string>((resolve, reject) => {
			execFile(
				bin('tsx'),
				[join(root, 'src', 'bin.ts'), bin('payload'), ...args],
				{
					cwd: project,
					env: {
						...process.env,
						NODE_ENV: 'development',
						PAYLOAD_CONFIG_PATH: 'src/payload.config.ts',
						PAYLOAD_PGLITE_DATA_DIR: '.cache/pglite',
					},
				},
				(error, stdout, stderr) => {
					if (error === null) {
						resolve(stdout + stderr)
					} else {
						reject(new Error(`payload ${args.join(' ')} failed:\n${stdout}${stderr}`))
					}
				},
			)
		})

	const migrationFiles = async () => {
		const files = await readdir(join(project, 'src', 'migrations'))
		return files.filter((file) => file.endsWith('.ts') && file !== 'index.ts')
	}

	/** @description The source of the migration whose name contains `name`. */
	const migrationSource = async (name: string) => {
		const files = await migrationFiles()
		const file = files.find((candidate) => candidate.includes(name)) ?? name
		return readFile(join(project, 'src', 'migrations', file), 'utf8')
	}

	/** @description Edits the copy's config, as a developer edits theirs for the next release. */
	const replaceInConfig = async (from: string, to: string) => {
		const configPath = join(project, 'src', 'payload.config.ts')
		const config = await readFile(configPath, 'utf8')
		await writeFile(configPath, config.replaceAll(from, to))
	}

	beforeAll(async () => {
		// Inside the repository, so the copy resolves Payload and this package like a real app does.
		const scratch = join(root, '.tmp')
		await mkdir(scratch, { recursive: true })
		project = await mkdtemp(join(scratch, 'migrations-'))
		await cp(join(root, 'examples', 'migrations', 'src'), join(project, 'src'), { recursive: true })
		// The copy sits as deep as the example, so its tsconfig's `extends` still resolves.
		await cp(join(root, 'examples', 'migrations', 'tsconfig.json'), join(project, 'tsconfig.json'))
	})

	afterAll(async () => {
		await rm(project, { recursive: true, force: true })
	})

	test('generates and applies the first migration', async () => {
		await payloadCLI('migrate:create', 'initial')
		await expect(migrationFiles()).resolves.toHaveLength(1)
		const output = await payloadCLI('migrate')
		expect(output).toMatch(/Migrated:\s+\d+_\d+_initial/u)
	})

	test('a schema change generates and applies only the difference', async () => {
		// The next release: the collection gains a field.
		await replaceInConfig('Articles }', 'ArticlesWithSummary }')
		await replaceInConfig('[Articles]', '[ArticlesWithSummary]')
		await payloadCLI('migrate:create', 'add-summary')
		await expect(migrationFiles()).resolves.toHaveLength(2)
		await expect(migrationSource('add_summary')).resolves.toContain('ADD COLUMN "summary"')
		const output = await payloadCLI('migrate')
		expect(output).toMatch(/Migrated:\s+\d+_\d+_add_summary/u)
	})

	test('nothing is left to generate once the migrations match the config', async () => {
		await payloadCLI('migrate:create', 'nothing', '--skip-empty')
		await expect(migrationFiles()).resolves.toHaveLength(2)
	})

	test('the migrated database serves the new schema', async () => {
		const database = await startPGlite({ dataDir: join(project, '.cache', 'pglite') })
		const config = await buildConfig({
			collections: [ArticlesWithSummary],
			db: withPGlite(postgresAdapter({ pool: {}, push: false }), { url: database.url }),
			secret: 'migrations-example-secret',
			telemetry: false,
		})
		const payload = await getPayload({ key: 'migrations-example-check', config })
		try {
			const article = await payload.create({
				collection: 'articles',
				data: { title: 'Hello', tags: ['intro'], summary: 'A first article.' },
				overrideAccess: true,
			})
			expect(article).toMatchObject({
				title: 'Hello',
				tags: ['intro'],
				summary: 'A first article.',
			})
		} finally {
			await payload.destroy()
			await database.close()
		}
	})
})
