import { expect, type Page } from '@playwright/test';

/** Open the initially collapsed Inspector in a wide workspace. */
export async function openWorkInspector(page: Page) {
	const toggle = page.getByRole('button', { name: 'Inspector panel' });
	await expect(toggle).toHaveAttribute('aria-expanded', 'false');
	await expect(page.getByTestId('work-inspector')).toHaveCount(0);
	await toggle.click();
	await expect(toggle).toHaveAttribute('aria-expanded', 'true');
	await expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
}

/** Every device draft write fails as a full disk would (fences still work). */
export async function failDraftWrites(page: Page) {
	await page.addInitScript(() => {
		// eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own receiver
		const put = IDBObjectStore.prototype.put;
		IDBObjectStore.prototype.put = function (this: IDBObjectStore, value, key) {
			if (this.name === 'drafts') throw new DOMException('fixture quota', 'QuotaExceededError');
			return put.call(this, value, key);
		};
	});
}
