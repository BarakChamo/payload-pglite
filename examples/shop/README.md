# Shop: an existing app with `withPGlite`

A small shop whose orders take stock. It is written the way a production app is: one config, Payload's own `@payloadcms/db-postgres` adapter, a hook that changes two collections in one transaction. `withPGlite` is the only addition, and in production it does nothing.

| File                                             | What it shows                                                                           |
| ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| [`src/config.ts`](src/config.ts)                 | The config: `withPGlite(postgresAdapter(...), { url: env.PAYLOAD_PGLITE_URL })`         |
| [`src/payload.config.ts`](src/payload.config.ts) | The file Payload and Next.js load, reading the environment explicitly                   |
| [`src/collections.ts`](src/collections.ts)       | Products and orders; the `beforeChange` hook that takes stock, passing `req` throughout |
| [`shop.test.ts`](shop.test.ts)                   | The behavior on a real Postgres engine                                                  |

## Running it in your app

```json
{
	"scripts": {
		"dev": "payload-pglite next dev",
		"payload": "payload-pglite payload"
	}
}
```

- **Development:** `npm run dev`. The command starts PGlite in `.cache/pglite` and sets `PAYLOAD_PGLITE_URL`; the wrapper points the adapter at it.
- **Production:** deploy as usual with `DATABASE_URL`. `PAYLOAD_PGLITE_URL` is never set, so `withPGlite` returns `postgresAdapter(...)` itself.

## What the tests prove

- **An order takes stock in the same transaction.** The hook reads the product and lowers its stock with `req`, so both writes commit together.
- **A refused order changes nothing.** The hook throws a 409 when stock is short; Postgres rolls back everything the operation did.
- **Concurrent orders never oversell.** Five orders for the last three items: three succeed, two are refused, and stock ends at zero.

The hook passes `req` to every nested call. Without it, the nested call would wait for the connection its own order holds and fail with `PGliteConnectionWaitError`; in production it would run outside the transaction, and a refused order could still take stock.

## Access control

Anyone can browse products and place orders; everything else takes a signed-in user (Payload's default). Taking stock is the shop's own bookkeeping, so the hook's nested calls use `overrideAccess: true`. In tests, stock is set with `overrideAccess: true`, as an admin would; orders are placed as the public.
