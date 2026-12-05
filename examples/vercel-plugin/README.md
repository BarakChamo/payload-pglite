# Vercel Postgres with the plugin

A docs site deployed on Vercel with `@payloadcms/db-vercel-postgres`. `pglitePlugin` points the adapter at PGlite in development; in production the plugin does nothing and the adapter reaches Vercel Postgres (Neon) as configured.

| File                                             | What it shows                                                               |
| ------------------------------------------------ | --------------------------------------------------------------------------- |
| [`src/config.ts`](src/config.ts)                 | `db: vercelPostgresAdapter(...)`, `plugins: [pglitePlugin({ url })]`        |
| [`src/payload.config.ts`](src/payload.config.ts) | The file Payload and Next.js load                                           |
| [`src/collections.ts`](src/collections.ts)       | Editors (auth) and pages with drafts; the public reads published pages only |
| [`vercel-plugin.test.ts`](vercel-plugin.test.ts) | The behavior on PGlite                                                      |

## Running it in your app

```json
{
	"scripts": {
		"dev": "payload-pglite next dev"
	}
}
```

`vercel dev` works the same way: `payload-pglite vercel dev`.

Don't set `forceUseVercelPostgres: true` in development: it routes queries through Neon's WebSocket driver, which PGlite can't serve, and the plugin refuses it. If you need it in production, set it from the environment: `forceUseVercelPostgres: process.env.NODE_ENV === 'production'`.

## What the tests prove

- **Editors sign in.** `payload.login` hashes and checks the password and writes a session, through PGlite.
- **Drafts stay private, and published pages are public.** The access rule `req.user ? true : { _status: { equals: 'published' } }` becomes SQL that PGlite runs.
- **Every save is a version.** Publishing a draft leaves both versions in `_pages_v`.
- **Unique indexes hold.** A duplicate slug is refused by Postgres itself.

## Wrapper or plugin?

The plugin and `withPGlite` do the same thing. The plugin keeps `db` exactly as Vercel's docs write it, which some teams prefer; the wrapper keeps the whole database setup in one expression. See [Adapters](../../docs/adapters.md).
