/**
 * @description The admin UI on PGlite, through Next.js dev under the `payload-pglite` command:
 * seeded posts list, a post created in the admin persists and lands in the audit log through the
 * hook's transaction, and a draft is stored as a draft.
 */

import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

const login = async (page: Page) => {
	await page.goto('/admin')
	const email = page.locator('input[name="email"]')
	const loginForm = await email
		.waitFor({ state: 'visible', timeout: 3000 })
		.then(() => true)
		.catch(() => false)
	if (loginForm) {
		await email.fill('dev@payloadcms.com')
		await page.locator('input[name="password"]').fill('test')
		await page.locator('button[type="submit"]').click()
	}
	await expect(page).not.toHaveURL(/login/u, { timeout: 60_000 })
}

type Found = { readonly totalDocs: number; readonly docs: readonly Record<string, unknown>[] }

const find = async (page: Page, path: string): Promise<Found> => {
	const response = await page.request.get(path)
	expect(response.ok()).toBe(true)
	const body: unknown = await response.json()
	return body as Found
}

const countOf = async (page: Page, path: string): Promise<number> => {
	const found = await find(page, path)
	return found.totalDocs
}

const docsOf = async (page: Page, path: string): Promise<Found['docs']> => {
	const found = await find(page, path)
	return found.docs
}

test.beforeEach(async ({ page }) => {
	await login(page)
})

test('lists the posts seeded on PGlite', async ({ page }) => {
	await page.goto('/admin/collections/posts')
	const rows = page.locator('table tbody tr')
	await expect(rows).toHaveCount(3, { timeout: 60_000 })
	await expect(page.getByText('Hello from PGlite')).toBeVisible()
})

test('a post created in the admin is saved with its audit entry', async ({ page }) => {
	const title = `Written in the admin ${String(Date.now())}`
	await page.goto('/admin/collections/posts/create')
	await page.locator('#field-title').fill(title)
	await page.getByRole('button', { exact: true, name: 'Publish changes' }).click()

	const published = `/api/posts?where[title][equals]=${encodeURIComponent(title)}`
	await expect.poll(async () => countOf(page, published), { timeout: 30_000 }).toBe(1)
	const audits = await find(
		page,
		`/api/audits?where[note][equals]=${encodeURIComponent(`created ${title}`)}`,
	)
	expect(audits.totalDocs).toBe(1)
})

test('a draft saved in the admin is stored as a draft', async ({ page }) => {
	const title = `Draft ${String(Date.now())}`
	await page.goto('/admin/collections/posts/create')
	await page.locator('#field-title').fill(title)
	await page.getByRole('button', { name: /^save draft$/iu }).click()

	const where = `where[title][equals]=${encodeURIComponent(title)}`
	await expect
		.poll(async () => docsOf(page, `/api/posts?draft=true&${where}`), { timeout: 30_000 })
		.toMatchObject([{ _status: 'draft' }])
})
