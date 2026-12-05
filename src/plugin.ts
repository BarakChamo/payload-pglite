/**
 * @description The plugin form of {@link withPGlite}: one entry in `plugins` instead of wrapping
 * `db`.
 */

import type { Config, Plugin } from 'payload'

import { withPGlite } from './adapter.js'
import { resolveOptions } from './options.js'
import type { PGliteOptions } from './options.js'

/** @description Plugin slug, for cross-plugin discovery through `config.plugins`. */
export const PGLITE_PLUGIN_SLUG = 'payload-pglite'

/**
 * @description Applies {@link withPGlite} to the config's `db` with the same options. Without `url`
 * the config passes through unchanged. Runs first (`order: -100`) so plugins that read `db` see the
 * wrapped adapter.
 *
 * @example
 * 	plugins: [pglitePlugin({ url: process.env.PAYLOAD_PGLITE_URL })]
 *
 * @throws { TypeError } Invalid options, as soon as the plugin is created, and every case
 *   {@link withPGlite} refuses when the config is built.
 */
export function pglitePlugin(options: PGliteOptions = {}): Plugin {
	const resolved = resolveOptions('pglitePlugin', options)
	const plugin = (config: Config): Config => {
		if (resolved.url === undefined) {
			return config
		}
		return { ...config, db: withPGlite(config.db, resolved) }
	}
	return Object.assign(plugin, { slug: PGLITE_PLUGIN_SLUG, order: -100, options: { ...options } })
}
