import { defineConfig } from 'vitest/config'

const dirname = import.meta.dirname

export default defineConfig({
	resolve: { tsconfigPaths: true },
	root: dirname,
	test: {
		coverage: {
			include: ['src/**/*.ts'],
			exclude: ['src/exports/**', 'src/bin.ts'],
			reporter: ['text', 'html'],
		},
		projects: [
			{
				extends: true,
				test: { name: 'unit', environment: 'node', include: ['test/unit/**/*.test.ts'] },
			},
			{
				extends: true,
				test: {
					name: 'int',
					environment: 'node',
					// Payload's Postgres adapters remember the last schema they pushed, process-wide, and skip a
					// push that matches it: a second fresh database in the same file would get no tables.
					env: { PAYLOAD_FORCE_DRIZZLE_PUSH: 'true' },
					include: ['test/int/**/*.test.ts', 'examples/**/*.test.ts'],
					// Booting Payload pushes its whole schema into a fresh PGlite; slow CI runners need minutes.
					hookTimeout: 120_000,
					testTimeout: 60_000,
				},
			},
		],
	},
})
