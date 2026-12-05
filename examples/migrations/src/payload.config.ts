/**
 * @description The file the Payload CLI loads. Run it through `payload-pglite`:
 * `payload-pglite payload migrate:create <name>`, then `payload-pglite payload migrate`.
 */

import path from 'node:path'

import { Articles } from './collections.js'
import { migrationsConfig } from './config.js'

export default migrationsConfig(
	{
		DATABASE_URL: process.env['DATABASE_URL'],
		PAYLOAD_PGLITE_URL: process.env['PAYLOAD_PGLITE_URL'],
	},
	{
		collections: [Articles],
		migrationDir: path.resolve(import.meta.dirname, 'migrations'),
	},
)
