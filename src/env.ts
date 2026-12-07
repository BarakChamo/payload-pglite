/**
 * @description The `payload-pglite` command's single read of the environment. The launcher decides
 * from it; the child process inherits it untouched apart from the database URL.
 */

/** @description The environment the command was started with, forwarded to the child as it was. */
export const inheritedEnvironment: Readonly<NodeJS.ProcessEnv> = Object.freeze({ ...process.env })

const requestedDataDir = inheritedEnvironment['PAYLOAD_PGLITE_DATA_DIR']?.trim()

/**
 * @description The database directory, relative to `--cwd`: `PAYLOAD_PGLITE_DATA_DIR` or
 * `.cache/pglite`.
 */
export const dataDirSetting =
	requestedDataDir === undefined || requestedDataDir === '' ? '.cache/pglite' : requestedDataDir
