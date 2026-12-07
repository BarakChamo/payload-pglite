/**
 * @description Forces Drizzle's development schema push on the first connect to each PGlite
 * database. Payload's Postgres adapters remember the last schema they pushed, process-wide, and
 * skip a push that matches it, so a second fresh database in the same process (a test that wipes
 * and reopens one, two suites in one worker) would get no tables. Later connects to the same
 * database, such as hot reloads, keep the usual skip.
 */

const FORCE_PUSH = 'PAYLOAD_FORCE_DRIZZLE_PUSH'

const state = {
	/** @description Databases this process has connected to, by URL (each carries a per-start tag). */
	connected: new Set<string>(),
	/** @description First connects in progress, which share the forced setting. */
	forcing: 0,
	/** @description The setting to put back when the last of them finishes. */
	restoreTo: undefined as string | undefined,
}

/** @description Runs `connect` with the push forced if this process has not connected to `url`. */
export async function withFirstPushForced(
	url: string,
	connect: () => Promise<void>,
): Promise<void> {
	if (state.connected.has(url)) {
		await connect()
		return
	}
	if (state.forcing === 0) {
		state.restoreTo = process.env[FORCE_PUSH]
	}
	state.forcing += 1
	process.env[FORCE_PUSH] = 'true'
	try {
		await connect()
		state.connected.add(url)
	} finally {
		state.forcing -= 1
		if (state.forcing === 0) {
			if (state.restoreTo === undefined) {
				Reflect.deleteProperty(process.env, FORCE_PUSH)
			} else {
				process.env[FORCE_PUSH] = state.restoreTo
			}
		}
	}
}
