#!/usr/bin/env node
/** @description The `payload-pglite` executable. */

import { dataDirSetting, inheritedEnvironment } from './env.js'
import { parseInvocation, runWithPGlite, USAGE } from './launcher.js'

async function main(): Promise<number> {
	const invocation = parseInvocation(process.argv.slice(2), process.cwd())
	if (invocation.kind === 'help') {
		process.stdout.write(USAGE)
		return 0
	}
	if (invocation.kind === 'invalid') {
		process.stderr.write(USAGE)
		return 1
	}
	return runWithPGlite({
		...invocation,
		dataDir: dataDirSetting,
		environment: inheritedEnvironment,
		stderr: (text) => {
			process.stderr.write(text)
		},
	})
}

void main().then(
	(code) => {
		process.exitCode = code
	},
	() => {
		process.stderr.write('payload-pglite: the database could not be closed cleanly.\n')
		process.exitCode = 1
	},
)
