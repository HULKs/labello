import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

// Visual smoke for the design-system gallery at the product's viewport classes
// (decision 15, Viewports). It checks reflow and the shared behaviour, and keeps
// a full-page capture per width. Set LABELLO_GALLERY_SHOTS to also write them there.
const viewports = [
	{ name: 'desktop', width: 1440, height: 1000, deviceScaleFactor: 1 },
	{ name: 'ipad', width: 820, height: 1180, deviceScaleFactor: 2 },
	{ name: 'phone', width: 390, height: 844, deviceScaleFactor: 3 },
	// 1288 × 820 at 200% browser zoom lays out like 644 × 410 CSS pixels at DPR 2.
	{ name: 'zoom200', width: 644, height: 410, deviceScaleFactor: 2 },
	// The narrowest phone and the short landscape case (inventory 15, viewport matrix).
	{ name: 'phone320', width: 320, height: 568, deviceScaleFactor: 2 },
	{ name: 'short320', width: 320, height: 320, deviceScaleFactor: 2 }
] as const;

for (const viewport of viewports) {
	test.describe(`gallery at ${viewport.name}`, () => {
		test.use({
			viewport: { width: viewport.width, height: viewport.height },
			deviceScaleFactor: viewport.deviceScaleFactor
		});

		test('reflows without page-level horizontal scrolling', async ({ page }, testInfo) => {
			await page.goto('/dev/gallery');
			await expect(page.getByRole('heading', { name: 'Touchline components' })).toBeVisible();
			await page.evaluate(() => document.fonts.ready);
			const overflow = await page.evaluate(
				() => document.documentElement.scrollWidth - document.documentElement.clientWidth
			);
			expect(overflow).toBeLessThanOrEqual(0);
			await expect(
				page.getByRole('button', { name: /^Dataset progress: 94 of 240 images fully labeled/ })
			).toBeVisible();
			await expect(page.getByRole('button', { name: 'Confirm & next' }).first()).toBeVisible();
			const shot = await page.screenshot({ fullPage: true, animations: 'disabled' });
			await testInfo.attach(`gallery-${viewport.name}`, { body: shot, contentType: 'image/png' });
			const directory = process.env.LABELLO_GALLERY_SHOTS;
			if (directory) {
				await mkdir(directory, { recursive: true });
				await page.screenshot({
					path: join(directory, `gallery-${viewport.name}.png`),
					fullPage: true,
					animations: 'disabled'
				});
			}
		});
	});
}

test.describe('gallery keyboard', () => {
	test.use({ viewport: { width: 1440, height: 1000 } });

	test('confirms once per Space press and keeps the decision label while busy', async ({
		page
	}) => {
		await page.goto('/dev/gallery');
		const decision = page
			.getByTestId('decision-sample')
			.getByRole('button', { name: 'Confirm & next' });
		await expect(decision).toHaveAttribute('aria-keyshortcuts', 'Space');
		await page.locator('body').press('Space');
		await expect(decision).toHaveAttribute('aria-busy', 'true');
		await expect(decision).toHaveAccessibleName('Confirm & next');
		await expect(page.getByTestId('live-polite')).toHaveText('Confirmed. Opened the next object.');
		await expect(decision).not.toHaveAttribute('aria-busy');
	});

	test('confirms once while Enter is held on the focused decision, then again on a fresh press', async ({
		page
	}) => {
		await page.goto('/dev/gallery');
		const decision = page
			.getByTestId('decision-sample')
			.getByRole('button', { name: 'Confirm & next' });
		const confirmed = page.getByRole('list', { name: 'Notifications' }).getByText('Confirmed.');
		await decision.focus();
		await expect(decision).toBeFocused();

		// Hold Enter: the first keydown activates the button; every further
		// keydown is auto-repeat and must not confirm the next item, also after
		// the busy transition has ended.
		await page.keyboard.down('Enter');
		await expect(decision).toHaveAttribute('aria-busy', 'true');
		while ((await decision.getAttribute('aria-busy')) === 'true') {
			await page.keyboard.down('Enter');
			await page.waitForTimeout(50);
		}
		for (let repeat = 0; repeat < 5; repeat += 1) {
			await page.keyboard.down('Enter');
			await expect(decision).not.toHaveAttribute('aria-busy');
		}
		await page.keyboard.up('Enter');
		await expect(confirmed).toHaveCount(1);
		await expect(decision).toBeFocused();

		// A fresh press after release confirms again.
		await page.keyboard.press('Enter');
		await expect(decision).toHaveAttribute('aria-busy', 'true');
		await expect(confirmed).toHaveCount(2);
		await expect(decision).not.toHaveAttribute('aria-busy');
	});

	test('confirms on the Space keydown of the focused decision, not again while held or on release', async ({
		page
	}) => {
		await page.goto('/dev/gallery');
		const decision = page
			.getByTestId('decision-sample')
			.getByRole('button', { name: 'Confirm & next' });
		const confirmed = page.getByRole('list', { name: 'Notifications' }).getByText('Confirmed.');
		await decision.focus();

		await page.keyboard.down('Space');
		await expect(decision).toHaveAttribute('aria-busy', 'true');
		while ((await decision.getAttribute('aria-busy')) === 'true') {
			await page.keyboard.down('Space');
			await page.waitForTimeout(50);
		}
		await expect(confirmed).toHaveCount(1);
		await page.keyboard.down('Space');
		await page.keyboard.up('Space');
		await page.waitForTimeout(300);
		await expect(decision).not.toHaveAttribute('aria-busy');
		await expect(confirmed).toHaveCount(1);
		await expect(decision).toBeFocused();
	});

	// All clear: after a decision, held or overlapping presses never confirm the
	// next item; everything has to be released first.
	test('Space held from enabled, then Enter, then Space released: one confirmation', async ({
		page
	}) => {
		await page.goto('/dev/gallery');
		const decision = page
			.getByTestId('decision-sample')
			.getByRole('button', { name: 'Confirm & next' });
		const confirmed = page.getByRole('list', { name: 'Notifications' }).getByText('Confirmed.');
		await decision.focus();

		await page.keyboard.down('Space');
		await expect(decision).toHaveAttribute('aria-busy', 'true');
		await page.keyboard.press('Enter');
		await expect(decision).not.toHaveAttribute('aria-busy');
		await page.keyboard.press('Enter');
		await page.keyboard.up('Space');
		await page.waitForTimeout(300);
		await expect(decision).not.toHaveAttribute('aria-busy');
		await expect(confirmed).toHaveCount(1);

		await page.keyboard.press('Space');
		await expect(decision).toHaveAttribute('aria-busy', 'true');
		await expect(confirmed).toHaveCount(2);
	});

	test('a Meta tap while Space is held does not release Space', async ({ page }) => {
		await page.goto('/dev/gallery');
		const decision = page
			.getByTestId('decision-sample')
			.getByRole('button', { name: 'Confirm & next' });
		const confirmed = page.getByRole('list', { name: 'Notifications' }).getByText('Confirmed.');
		await decision.focus();

		await page.keyboard.down('Space');
		await expect(decision).toHaveAttribute('aria-busy', 'true');
		await expect(decision).not.toHaveAttribute('aria-busy');
		await page.keyboard.down('Meta');
		await page.keyboard.up('Meta');
		await page.keyboard.press('Enter');
		await page.waitForTimeout(300);
		await expect(decision).not.toHaveAttribute('aria-busy');
		await expect(confirmed).toHaveCount(1);

		await page.keyboard.up('Space');
		await page.keyboard.press('Enter');
		await expect(decision).toHaveAttribute('aria-busy', 'true');
		await expect(confirmed).toHaveCount(2);
	});

	// A press that starts while the decision is busy is not a decision, even
	// when it is released after the decision is enabled again (Chromium clicks
	// a focused button on Space release).
	for (const [key, where] of [
		['Space', 'focused decision'],
		['Enter', 'focused decision'],
		['Space', 'workspace shortcut']
	] as const) {
		test(`ignores ${key} pressed while busy and released after, on the ${where}`, async ({
			page
		}) => {
			await page.goto('/dev/gallery');
			const decision = page
				.getByTestId('decision-sample')
				.getByRole('button', { name: 'Confirm & next' });
			const confirmed = page.getByRole('list', { name: 'Notifications' }).getByText('Confirmed.');
			// The shortcut is listed once the workspace has registered it.
			await expect(decision).toHaveAttribute('aria-keyshortcuts', 'Space');
			if (where === 'focused decision') await decision.focus();
			const start = async () => {
				if (where === 'focused decision') await page.keyboard.press(key);
				else await page.locator('body').press(key);
			};

			await start();
			await expect(decision).toHaveAttribute('aria-busy', 'true');
			// Second press while busy, held until the first confirmation finishes.
			await page.keyboard.down(key);
			while ((await decision.getAttribute('aria-busy')) === 'true') {
				await page.keyboard.down(key);
				await page.waitForTimeout(50);
			}
			await expect(confirmed).toHaveCount(1);
			await page.keyboard.down(key);
			await page.keyboard.up(key);
			await page.waitForTimeout(300);
			await expect(decision).not.toHaveAttribute('aria-busy');
			await expect(confirmed).toHaveCount(1);

			// A fresh press confirms.
			await start();
			await expect(decision).toHaveAttribute('aria-busy', 'true');
			await expect(confirmed).toHaveCount(2);
		});
	}

	test('keeps focus on an action whose label collapses to its icon', async ({ page }) => {
		await page.goto('/dev/gallery');
		const sample = page.getByTestId('decision-sample');
		const previous = sample.locator('[data-action="previous"]');
		await expect(previous).toHaveText(/Previous/);
		await expect(previous).not.toHaveAttribute('aria-label');
		await previous.focus();
		await previous.evaluate((element) => element.setAttribute('data-identity', 'kept'));
		await sample.evaluate((element) => (element.style.width = '40rem'));
		await expect(previous).toHaveAttribute('aria-label', 'Previous');
		await expect(previous).toHaveAttribute('data-identity', 'kept');
		await expect(previous).toBeFocused();
	});

	test('opens command search, runs an action and returns focus', async ({ page }) => {
		await page.goto('/dev/gallery');
		const search = page.getByRole('banner').getByRole('button', { name: 'Search actions' });
		await search.focus();
		await page.keyboard.press('Control+k');
		const dialog = page.getByRole('dialog', { name: 'Search actions' });
		await expect(dialog).toBeVisible();
		await page.keyboard.type('save');
		await page.keyboard.press('Enter');
		await expect(dialog).toBeHidden();
		await expect(search).toBeFocused();
		await expect(page.getByTestId('live-polite')).toHaveText('Saved on this device');
	});

	test('opens and closes the Workflow drawer with W and restores focus', async ({ page }) => {
		await page.goto('/dev/gallery');
		const toggle = page.getByRole('button', { name: 'Workflow panel' });
		await expect(toggle).toHaveAttribute('aria-disabled', 'false');
		await page.locator('body').press('w');
		const drawer = page.getByRole('dialog', { name: 'Workflow panel' });
		await expect(drawer).toBeVisible();
		await expect(drawer.getByText('Goal post')).toBeVisible();
		await page.keyboard.press('w');
		await expect(drawer).toBeHidden();
		await expect(toggle).toBeFocused();
	});

	test('moves overflowed actions into More when the bar narrows', async ({ page }) => {
		await page.goto('/dev/gallery');
		const sample = page.getByTestId('decision-sample');
		await expect(sample.getByRole('button', { name: 'Instructions' })).toBeVisible();
		await sample.evaluate((element) => (element.style.width = '22rem'));
		await expect(sample.getByRole('button', { name: 'More actions' })).toBeVisible();
		await expect(sample.getByRole('button', { name: 'Instructions' })).toBeHidden();
		await expect(sample.getByRole('button', { name: 'Confirm & next' })).toBeVisible();
		await sample.getByRole('button', { name: 'More actions' }).click();
		await expect(page.getByRole('menuitem', { name: 'Instructions' })).toBeVisible();
	});
});

// A pointer press (mouse, touch or pen) that starts on the busy decision and is
// released after the decision is enabled again is not a decision either. The
// browser clicks on release whatever `aria-disabled` says.
for (const pointer of ['mouse', 'touch', 'pen'] as const) {
	test.describe(`gallery ${pointer} press`, () => {
		test.use({ viewport: { width: 1440, height: 1000 }, hasTouch: pointer === 'touch' });

		test(`ignores a ${pointer} press started while busy and released after, then confirms on a fresh one`, async ({
			page
		}) => {
			await page.goto('/dev/gallery');
			const decision = page
				.getByTestId('decision-sample')
				.getByRole('button', { name: 'Confirm & next' });
			const confirmed = page.getByRole('list', { name: 'Notifications' }).getByText('Confirmed.');
			await expect(decision).toHaveAttribute('aria-keyshortcuts', 'Space');
			await decision.scrollIntoViewIfNeeded();
			const box = (await decision.boundingBox())!;
			const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
			const cdp = await page.context().newCDPSession(page);
			const down = async () => {
				if (pointer === 'mouse') {
					await page.mouse.move(point.x, point.y);
					await page.mouse.down();
				} else if (pointer === 'touch') {
					await cdp.send('Input.dispatchTouchEvent', {
						type: 'touchStart',
						touchPoints: [{ ...point, id: 1 }]
					});
				} else {
					await cdp.send('Input.dispatchMouseEvent', {
						type: 'mousePressed',
						...point,
						button: 'left',
						buttons: 1,
						clickCount: 1,
						pointerType: 'pen'
					});
				}
			};
			const up = async () => {
				if (pointer === 'mouse') await page.mouse.up();
				else if (pointer === 'touch')
					await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
				else
					await cdp.send('Input.dispatchMouseEvent', {
						type: 'mouseReleased',
						...point,
						button: 'left',
						buttons: 0,
						clickCount: 1,
						pointerType: 'pen'
					});
			};

			await page.evaluate(() => {
				const seen: string[] = [];
				Object.assign(window, { pointerTypes: seen });
				addEventListener('pointerdown', (event) => seen.push(event.pointerType), true);
			});

			// A whole press confirms.
			await down();
			await up();
			await expect(decision).toHaveAttribute('aria-busy', 'true');

			// A second press while busy, held until the first confirmation finishes.
			await down();
			await expect(decision).not.toHaveAttribute('aria-busy');
			await expect(confirmed).toHaveCount(1);
			await up();
			await page.waitForTimeout(300);
			await expect(decision).not.toHaveAttribute('aria-busy');
			await expect(confirmed).toHaveCount(1);

			// The presses were the intended pointer, on the decision.
			expect(
				await page.evaluate(() => (window as unknown as { pointerTypes: string[] }).pointerTypes)
			).toEqual([pointer, pointer]);

			// An ordinary click, tap or pen press confirms again.
			if (pointer === 'mouse') await decision.click();
			else if (pointer === 'touch') await decision.tap();
			else {
				await down();
				await up();
			}
			await expect(decision).toHaveAttribute('aria-busy', 'true');
			await expect(confirmed).toHaveCount(2);
		});
	});
}

test.describe('gallery mixed presses', () => {
	test.use({ viewport: { width: 1440, height: 1000 } });

	test('a mouse press from busy stays spent across an Enter decision made while it is held', async ({
		page
	}) => {
		await page.goto('/dev/gallery');
		const decision = page
			.getByTestId('decision-sample')
			.getByRole('button', { name: 'Confirm & next' });
		const confirmed = page.getByRole('list', { name: 'Notifications' }).getByText('Confirmed.');
		await expect(decision).toHaveAttribute('aria-keyshortcuts', 'Space');

		await decision.click();
		await expect(decision).toHaveAttribute('aria-busy', 'true');
		// Hold the mouse on the busy decision.
		await page.mouse.down();
		await expect(decision).not.toHaveAttribute('aria-busy');
		await expect(confirmed).toHaveCount(1);
		// Enter is a fresh press that starts while enabled: a decision.
		await page.keyboard.press('Enter');
		await expect(decision).toHaveAttribute('aria-busy', 'true');
		await expect(confirmed).toHaveCount(2);
		await expect(decision).not.toHaveAttribute('aria-busy');
		// Releasing the mouse that went down while busy is not.
		await page.mouse.up();
		await page.waitForTimeout(300);
		await expect(decision).not.toHaveAttribute('aria-busy');
		await expect(confirmed).toHaveCount(2);

		await decision.click();
		await expect(decision).toHaveAttribute('aria-busy', 'true');
		await expect(confirmed).toHaveCount(3);
	});
});

test.describe('gallery all clear', () => {
	test.use({ viewport: { width: 1440, height: 1000 } });

	test('mouse down, Space down, mouse up, Space up: one confirmation', async ({ page }) => {
		await page.goto('/dev/gallery');
		const decision = page
			.getByTestId('decision-sample')
			.getByRole('button', { name: 'Confirm & next' });
		const confirmed = page.getByRole('list', { name: 'Notifications' }).getByText('Confirmed.');
		await expect(decision).toHaveAttribute('aria-keyshortcuts', 'Space');
		await decision.hover();

		await page.mouse.down();
		await expect(decision).toBeFocused();
		await page.keyboard.down('Space');
		await expect(decision).toHaveAttribute('aria-busy', 'true');
		await page.mouse.up();
		await expect(decision).not.toHaveAttribute('aria-busy');
		await page.keyboard.up('Space');
		await page.waitForTimeout(300);
		await expect(decision).not.toHaveAttribute('aria-busy');
		await expect(confirmed).toHaveCount(1);

		await decision.click();
		await expect(decision).toHaveAttribute('aria-busy', 'true');
		await expect(confirmed).toHaveCount(2);
	});

	test('command search: a press on the busy decision result released after enable does not confirm', async ({
		page
	}) => {
		await page.goto('/dev/gallery');
		const decision = page
			.getByTestId('decision-sample')
			.getByRole('button', { name: 'Confirm & next' });
		const confirmed = page.getByRole('list', { name: 'Notifications' }).getByText('Confirmed.');
		await expect(decision).toHaveAttribute('aria-keyshortcuts', 'Space');

		await decision.click();
		await expect(decision).toHaveAttribute('aria-busy', 'true');
		await page.keyboard.press('Control+k');
		const dialog = page.getByRole('dialog', { name: 'Search actions' });
		const result = dialog.getByRole('option', { name: /Confirm & next/ });
		await expect(result).toHaveAttribute('aria-disabled', 'true');
		await result.hover();
		await page.mouse.down();
		await expect(result).toHaveAttribute('aria-disabled', 'false');
		await expect(confirmed).toHaveCount(1);
		await page.mouse.up();
		await page.waitForTimeout(300);
		await expect(decision).not.toHaveAttribute('aria-busy');
		await expect(confirmed).toHaveCount(1);
		// The refused press leaves the search open; a fresh click confirms.
		await expect(dialog).toBeVisible();
		await result.click();
		await expect(dialog).toBeHidden();
		await expect(decision).toHaveAttribute('aria-busy', 'true');
		await expect(confirmed).toHaveCount(2);
	});
});

test.describe('reduced motion', () => {
	test.use({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });

	test('jumps the touchline instead of animating it', async ({ page }) => {
		await page.goto('/dev/gallery');
		const segment = page.locator('[data-testid="touchline"] [data-segment="done0"]');
		const duration = await segment.evaluate(
			(element) => getComputedStyle(element).transitionDuration
		);
		expect(duration).toBe('0s');
	});

	test('fades a toast in without sliding it', async ({ page }) => {
		await page.goto('/dev/gallery');
		await page.getByTestId('decision-sample').locator('[data-action="save"]').click();
		const toast = page.getByRole('list', { name: 'Notifications' }).getByRole('listitem');
		await expect(toast).toHaveText(/Saved on this device/);
		const translate = await toast.evaluate((element) =>
			getComputedStyle(element).getPropertyValue('--tw-enter-translate-y').trim()
		);
		expect(['', '0', '0px']).toContain(translate);
	});
});
