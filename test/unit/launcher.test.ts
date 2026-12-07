/** @description How the `payload-pglite` command reads its command line. */

import { describe, expect, test } from 'vitest'

import { parseInvocation, USAGE } from '../../src/launcher.js'

describe('parseInvocation', () => {
	test('should run the command in the current directory by default', () => {
		// Given / When: a command with arguments
		const invocation = parseInvocation(['next', 'dev', '--turbo'], '/work/app')
		// Then: it runs there with its arguments untouched
		expect(invocation).toStrictEqual({
			kind: 'run',
			cwd: '/work/app',
			command: 'next',
			args: ['dev', '--turbo'],
		})
	})

	test('should resolve --cwd against the current directory', () => {
		// Given / When: a relative and an absolute --cwd
		const relative = parseInvocation(['--cwd', 'apps/admin', 'npm', 'run', 'dev'], '/work')
		const absolute = parseInvocation(['--cwd', '/srv/app', 'payload', 'migrate'], '/work')
		// Then: both name an absolute directory
		expect(relative).toMatchObject({
			cwd: '/work/apps/admin',
			command: 'npm',
			args: ['run', 'dev'],
		})
		expect(absolute).toMatchObject({ cwd: '/srv/app', command: 'payload', args: ['migrate'] })
	})

	test('should treat flags after the command as the command’s own', () => {
		// Given / When: --cwd and --help after the command
		const invocation = parseInvocation(['payload', '--help', '--cwd', 'x'], '/work')
		// Then: they are passed through, not read by payload-pglite
		expect(invocation).toMatchObject({ command: 'payload', args: ['--help', '--cwd', 'x'] })
	})

	test.each([['--help'], ['-h']])('should recognise %s', (flag) => {
		expect(parseInvocation([flag], '/work')).toStrictEqual({ kind: 'help' })
	})

	test.each([
		['nothing at all', []],
		['--cwd without a directory', ['--cwd']],
		['--cwd without a command', ['--cwd', 'apps/admin']],
		['an empty command', ['']],
	])('should refuse %s', (_case, argv) => {
		expect(parseInvocation(argv, '/work')).toStrictEqual({ kind: 'invalid' })
	})
})

describe('USAGE', () => {
	test('should name both variables the child receives, the switch-off and the production guard', () => {
		expect(USAGE).toContain('PAYLOAD_PGLITE_URL')
		expect(USAGE).toContain('DATABASE_URL')
		expect(USAGE).toContain('PAYLOAD_PGLITE_DATA_DIR')
		expect(USAGE).toContain('PAYLOAD_PGLITE=off')
		expect(USAGE).toContain('NODE_ENV=production')
	})
})
