import { expect, type Locator, type Page } from '@playwright/test';

// Exercise the tab order. Locator.focus() would hide a missing tab stop.
export async function tabTo(page: Page, control: Locator) {
	await expect(control).toBeVisible();
	const trace: string[] = [];
	for (let press = 0; press < 100; press++) {
		const state = await control.evaluate((target) => {
			const current = document.activeElement;
			return {
				here: target === current,
				backwards:
					!!current &&
					current !== document.body &&
					!!(current.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_PRECEDING),
				role: current?.getAttribute('role') ?? current?.tagName ?? 'none'
			};
		});
		if (state.here) return;
		trace.push(state.role);
		await page.keyboard.press(state.backwards ? 'Shift+Tab' : 'Tab');
	}
	throw new Error(
		`Target missing from sequential focus. Last ten stops: ${trace.slice(-10).join(', ')}`
	);
}

export async function activate(page: Page, control: Locator) {
	await tabTo(page, control);
	await page.keyboard.press('Enter');
}

export async function keyboardLogin(page: Page) {
	await page.goto('/login');
	await activate(page, page.getByRole('button', { name: 'Sign in as local administrator' }));
	await expect(page).toHaveURL(/\/datasets$/);
	await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
}
