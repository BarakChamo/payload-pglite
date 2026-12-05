/** @description The file Payload and Next.js load: the docs site's config for this environment. */

import { docsConfig } from './config.js'

export default docsConfig({
	POSTGRES_URL: process.env['POSTGRES_URL'],
	PAYLOAD_PGLITE_URL: process.env['PAYLOAD_PGLITE_URL'],
	PAYLOAD_SECRET: process.env['PAYLOAD_SECRET'],
})
