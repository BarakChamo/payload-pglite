/**
 * @description The options shared by `withPGlite` and `pglitePlugin`, and their validation. Plain
 * checks rather than a schema library: the root entry ships in deployed configs and stays
 * dependency-free.
 */

/**
 * @description How long a call may wait for the single connection before failing with an
 * explanation.
 */
const DEFAULT_CONNECTION_TIMEOUT_MS = 30_000

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]'])

const POSTGRES_PROTOCOLS: ReadonlySet<string> = new Set(['postgres:', 'postgresql:'])

/** @description Options for {@link withPGlite} and `pglitePlugin`. */
export type PGliteOptions = {
	/**
	 * @description The running PGlite's URL, normally `PAYLOAD_PGLITE_URL` as set by the
	 * `payload-pglite` command, or `url` from `startPGlite`. Absent: everything passes through
	 * unchanged, so one config serves development and deployments.
	 */
	readonly url?: string | undefined
	/**
	 * @description Milliseconds a database call may wait for the single connection before it fails
	 * with `PGliteConnectionWaitError`. Defaults to 30 000.
	 */
	readonly connectionTimeoutMs?: number | undefined
}

/** @description Options after validation, with the default applied. */
export type ResolvedOptions = {
	readonly url: string | undefined
	readonly connectionTimeoutMs: number
}

function isLoopbackPostgresURL(value: string): boolean {
	if (!URL.canParse(value)) {
		return false
	}
	const { protocol, hostname } = new URL(value)
	return POSTGRES_PROTOCOLS.has(protocol) && LOOPBACK_HOSTS.has(hostname)
}

/**
 * @description Validates the options a caller passed.
 *
 * @throws { TypeError } When `url` is not a `postgres://` URL on 127.0.0.1, localhost or [::1], or
 *   `connectionTimeoutMs` is not a positive integer. The message never repeats the URL, which can
 *   carry credentials.
 */
export function resolveOptions(caller: string, options: PGliteOptions): ResolvedOptions {
	const { url, connectionTimeoutMs = DEFAULT_CONNECTION_TIMEOUT_MS } = options
	if (url !== undefined && !isLoopbackPostgresURL(url)) {
		throw new TypeError(
			`${caller}: the PGlite URL must be a postgres:// URL on 127.0.0.1, localhost or [::1]. ` +
				'Pass the URL the payload-pglite command or startPGlite gives you.',
		)
	}
	if (!Number.isInteger(connectionTimeoutMs) || connectionTimeoutMs <= 0) {
		throw new TypeError(`${caller}: connectionTimeoutMs must be a positive integer.`)
	}
	return { url, connectionTimeoutMs }
}
