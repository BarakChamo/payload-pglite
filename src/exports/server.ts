/**
 * @description `payload-pglite/server`: starts an embedded PostgreSQL in-process, for tests and
 * tools. It loads the PGlite engine, so keep it out of a deployed Payload config.
 */

export { PGliteStartError, startPGlite } from '../server.js'
export type {
	PGliteOwner,
	PGliteQueryResult,
	PGliteStartErrorCode,
	RunningPGlite,
	StartPGliteOptions,
} from '../server.js'
