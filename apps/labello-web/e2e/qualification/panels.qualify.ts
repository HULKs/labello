import { expect, test } from '@playwright/test';
import { seedOneObject, uniqueDataset } from '../live/seed';
import { contentOverflow, pageOverflow } from '../viewports';
import { activate, keyboardLogin, tabTo } from './keyboard';

test('sign-in keeps its target, label and focus contrast at compact widths and enlarged text', async ({
	page
}) => {
	await page.goto('/login');
	const signIn = page.getByRole('button', { name: 'Sign in as local administrator' });
	await tabTo(page, signIn);
	const paint = await signIn.evaluate(async (element) => {
		await Promise.all(element.getAnimations().map((animation) => animation.finished));
		const pixel = document.createElement('canvas').getContext('2d')!;
		function luminance(color: string) {
			pixel.clearRect(0, 0, 1, 1);
			pixel.fillStyle = color;
			pixel.fillRect(0, 0, 1, 1);
			const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
			if (a !== 255) throw new Error('Expected an opaque foreground or resolved surface.');
			const linear = (channel: number) => {
				const v = channel / 255;
				return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
			};
			return 0.2126 * linear(r!) + 0.7152 * linear(g!) + 0.0722 * linear(b!);
		}
		function background(start: Element | null): string {
			for (let node = start; node; node = node.parentElement) {
				const color = getComputedStyle(node).backgroundColor;
				if (color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') return color;
			}
			throw new Error('No opaque surface behind the sign-in control.');
		}
		function contrast(first: string, second: string) {
			const a = luminance(first),
				b = luminance(second);
			return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
		}
		const style = getComputedStyle(element);
		return {
			text: contrast(style.color, background(element)),
			focus: contrast(style.outlineColor, background(element.parentElement)),
			outline: style.outlineStyle,
			width: parseFloat(style.outlineWidth)
		};
	});
	expect(paint.text).toBeGreaterThanOrEqual(4.5);
	expect(paint.focus).toBeGreaterThanOrEqual(3);
	expect(paint.outline).not.toBe('none');
	expect(paint.width).toBeGreaterThanOrEqual(2);
	for (const [width, height] of [
		[1440, 1000],
		[1288, 820],
		[600, 800],
		[390, 844],
		[320, 568],
		[320, 320],
		[644, 410]
	] as const) {
		await page.setViewportSize({ width, height });
		await expect(signIn).toBeVisible();
		const box = await signIn.boundingBox();
		expect(box!.width).toBeGreaterThanOrEqual(44);
		expect(box!.height).toBeGreaterThanOrEqual(44);
		expect(await page.evaluate(pageOverflow)).toBeLessThanOrEqual(1);
		expect(await page.evaluate(contentOverflow)).toBeLessThanOrEqual(1);
	}
	await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
	await expect(signIn).toBeFocused();
	expect(await page.evaluate(pageOverflow)).toBeLessThanOrEqual(1);
	expect(await page.evaluate(contentOverflow)).toBeLessThanOrEqual(1);
	await page.keyboard.press('Enter');
	await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
});

test('keyboard recovers an administration read and closes Statistics back to its trigger', async ({
	page
}) => {
	await keyboardLogin(page);
	const dataset = uniqueDataset('panel-keys');
	await seedOneObject(page, dataset);
	const path = `**/api/datasets/${dataset}/configuration`;
	let waitingForKey = false;
	let recovered = false;
	await page.route(path, async (route) => {
		if (
			waitingForKey &&
			!recovered &&
			(await page.evaluate(() => document.documentElement.dataset.retryPressed === 'true'))
		)
			recovered = true;
		if (recovered) await route.continue();
		else await route.abort();
	});
	await page.goto(`/datasets/${dataset}/admin/overview`);
	const alert = page
		.getByRole('alert')
		.filter({ hasText: 'Couldn’t load this dataset’s settings.' });
	const retry = alert.getByRole('button', { name: 'Try again' });
	await tabTo(page, retry);
	await page.evaluate(() => {
		document.addEventListener(
			'keydown',
			(event) => {
				if (event.key === 'Enter') document.documentElement.dataset.retryPressed = 'true';
			},
			{ once: true, capture: true }
		);
	});
	waitingForKey = true;
	await page.keyboard.press('Enter');
	await expect(page.getByLabel('Dataset name')).toHaveValue('Playwright');
	const trigger = page.getByRole('button', { name: 'Statistics', exact: true });
	await activate(page, trigger);
	const dialog = page.getByRole('dialog', { name: /Statistics/ });
	const close = dialog.getByRole('button', { name: 'Close', exact: true });
	const workflowLink = dialog.getByRole('link', { name: 'Ball boxes', exact: true });
	const scope = dialog.getByRole('combobox', { name: 'Statistics scope' });
	async function crossScrollArea(key: 'Tab' | 'Shift+Tab') {
		await page.keyboard.press(key);
		// Firefox includes the dialog's scrollable body in the native tab order.
		const onScrollArea = await scope.evaluate((select) => {
			const focused = document.activeElement;
			return (
				focused instanceof HTMLDivElement &&
				select.closest('[role="dialog"]')?.contains(focused) &&
				focused.contains(select) &&
				getComputedStyle(focused).overflowY === 'auto' &&
				focused.scrollHeight > focused.clientHeight
			);
		});
		if (onScrollArea) await page.keyboard.press(key);
	}
	await expect(workflowLink).toBeVisible();
	await expect(close).toBeFocused();
	await crossScrollArea('Tab');
	await expect(scope).toBeFocused();
	await crossScrollArea('Shift+Tab');
	await expect(close).toBeFocused();
	await page.keyboard.press('Shift+Tab');
	await expect(dialog.getByRole('link', { name: /1 remaining/ })).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(close).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	await expect(trigger).toBeFocused();
});
