import { withPayload } from '@payloadcms/next/withPayload'

/** @type { import('next').NextConfig } */
const nextConfig = {
	// Portless serves the dev app at http://payload-pglite.localhost (and *.payload-pglite.localhost for worktrees)
	allowedDevOrigins: [
		'payload-pglite.localhost',
		'*.payload-pglite.localhost',
		'payload-pglite-e2e.localhost',
	],
	/**
	 * @param { { resolve: { extensionAlias?: Record<string, string[]> } } } webpackConfig The webpack
	 *   config Next.js built; only its module resolution is adjusted.
	 */
	webpack: (webpackConfig) => {
		webpackConfig.resolve.extensionAlias = {
			'.cjs': ['.cts', '.cjs'],
			'.js': ['.ts', '.tsx', '.js', '.jsx'],
			'.mjs': ['.mts', '.mjs'],
		}
		return webpackConfig
	},
	serverExternalPackages: ['@electric-sql/pglite', '@electric-sql/pglite-socket'],
}

export default withPayload(nextConfig, { devBundleServerPackages: false })
