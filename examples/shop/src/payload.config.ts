/** @description The file Payload and Next.js load: the shop's config for this process's environment. */

import { shopConfig } from './config.js'

export default shopConfig({
	DATABASE_URL: process.env['DATABASE_URL'],
	PAYLOAD_PGLITE_URL: process.env['PAYLOAD_PGLITE_URL'],
	PAYLOAD_SECRET: process.env['PAYLOAD_SECRET'],
})
