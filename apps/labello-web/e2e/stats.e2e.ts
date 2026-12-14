import { expect, test, type Page } from '@playwright/test';
import { contentOverflow, viewports } from './viewports.js';

const statistics = (page: Page) => page.getByRole('dialog', { name: 'Statistics' });

test.describe('statistics', () => {
	test.use({ viewport: { width: 1440, height: 1000 } });

	test('keeps the scope and Close independently usable with enlarged text', async ({ page }) => {
		await page.setViewportSize({ width: 320, height: 320 });
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&stats=robots');
		await page.addStyleTag({ content: 'html { font-size: 32px }' });
		const dialog = statistics(page);
		const close = dialog.getByRole('button', { name: 'Close', exact: true });
		await expect(close).toBeFocused();
		const scope = dialog.getByRole('combobox', { name: 'Statistics scope' });
		await expect(scope).toBeVisible();
		const statsRect = await scope.boundingBox();
		const closeRect = await close.boundingBox();
		if (!statsRect || !closeRect) throw new Error('Missing Statistics control');
		expect(closeRect.width).toBeGreaterThanOrEqual(44);
		expect(closeRect.x + closeRect.width).toBeLessThanOrEqual(320);
		expect(
			statsRect.x + statsRect.width <= closeRect.x || statsRect.y >= closeRect.y + closeRect.height
		).toBe(true);
		await close.click();
		await expect(dialog).toHaveCount(0);
	});

	test('leads with fully labeled images, then what is left and the secondary pair share', async ({
		page
	}) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&stats=robots');
		const dialog = statistics(page);
		await expect(dialog.getByTestId('progress-headline')).toHaveText(
			/14\s*of 96 images fully labeled\s*14% of images/
		);
		await expect(dialog.getByText('25 images have one workflow left.')).toBeVisible();
		await expect(dialog.getByTestId('progress-pairs')).toContainText(
			'eligible image–workflow pairs complete'
		);
		const histogram = dialog.getByRole('table', { name: 'Images by how many workflows are left' });
		await expect(histogram.getByRole('row', { name: /One workflow left 25/ })).toBeVisible();
		await expect(histogram.getByRole('row', { name: /Outside full coverage 2/ })).toBeVisible();
		await expect(dialog.getByText('2 images are outside full coverage.')).toBeVisible();

		await expect(dialog.getByRole('link', { name: /img-0001/ })).toBeVisible();
		await dialog.getByRole('button', { name: 'Next images' }).click();
		await expect(dialog.getByRole('link', { name: /img-0051/ })).toBeVisible();
		await expect(dialog.getByRole('link', { name: /img-0001/ })).toHaveCount(0);

		// Last blockers carry the workflow's name from the members' summary read.
		const blockers = dialog.getByRole('table', {
			name: 'Last workflow left, by workflow and next action'
		});
		await expect(blockers.getByRole('link', { name: 'Ball boxes' })).toHaveAttribute(
			'href',
			'/datasets/robots/inspect?workflow=bounding_box%3Aball'
		);
		await expect(dialog.getByTestId('blocker-totals')).toContainText('25 images');
		const workflows = dialog.getByRole('table', { name: 'Completion by workflow' });
		await expect(workflows.getByRole('row', { name: /Ball boxes 41 94 43\.61%/ })).toBeVisible();
		await workflows.getByRole('button', { name: 'Share' }).click();
		await expect(workflows.getByRole('row').nth(1)).toContainText('Robot boxes');
	});

	test('restarts stale image paging even when the first page was just cached', async ({ page }) => {
		await page.goto('/datasets/robots/inspect?scenario=inspectStale&stats=robots');
		const dialog = statistics(page);
		const next = dialog.getByRole('button', { name: 'Next images' });
		const stale = page.waitForResponse(
			(r) => r.url().includes('/progress/images?') && r.status() === 409
		);
		await next.click();
		await stale;
		await expect(dialog.getByRole('link', { name: /img-0001/ })).toBeVisible();
		await next.click();
		await expect(dialog.getByRole('link', { name: /img-0051/ })).toBeVisible();
	});

	test('the touchline on Inspect opens the same Progress', async ({ page }) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin');
		const rail = page.getByRole('button', {
			name: 'Dataset progress: 14 of 96 images fully labeled. Open details'
		});
		await rail.click();
		await page.getByRole('link', { name: 'Open progress' }).click();
		await expect(page).toHaveURL(/[?&]stats=robots/);
		await expect(statistics(page).getByTestId('progress-headline')).toContainText('14');
	});

	for (const screen of ['annotate', 'review']) {
		test(`refreshes the ${screen} rail until the scan completes with Statistics closed`, async ({
			page
		}) => {
			await page.goto(`/datasets/robots/${screen}?scenario=statsBuilding`);
			const rail = page.getByTestId('touchline');
			await expect(rail).toHaveAccessibleName(/of 96 images fully labeled/);
			await expect(rail).toHaveAccessibleName(/of 116 images fully labeled/, { timeout: 10_000 });
			await expect(statistics(page)).toHaveCount(0);
		});
	}

	test('keeps the last count while updating and explains a grown dataset', async ({ page }) => {
		await page.goto('/datasets/robots/inspect?scenario=statsBuilding&stats=robots');
		const dialog = statistics(page);
		await expect(
			dialog.getByRole('status').filter({ hasText: 'Updating image counts' })
		).toBeVisible();
		const headline = dialog.getByTestId('progress-headline');
		await expect(headline).toContainText('of 96 images');
		// Three building samples put the fourth read six seconds after the first.
		await expect(headline).toContainText('of 116 images', { timeout: 10_000 });
		await expect(dialog.getByTestId('denominator')).toHaveText(
			/grew from 96 to 116 images, so the share of fully labeled images can drop/,
			{ timeout: 10_000 }
		);
	});

	test('switches scope to every accessible dataset and back through a row', async ({ page }) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&stats=robots');
		const dialog = statistics(page);
		await dialog.getByLabel('Statistics scope').selectOption('all');
		await expect(page).toHaveURL(/[?&]stats=all/);
		const table = dialog.getByRole('table', { name: 'Workflow assignment completion by dataset' });
		await table.getByRole('link', { name: 'Robot boxes' }).click();
		await expect(page).toHaveURL(/[?&]stats=robots/);
		await expect(dialog.getByTestId('progress-headline')).toBeVisible();
	});

	test('shows the podium with its tie, exact points and pages of exact ranks', async ({ page }) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&stats=robots');
		const dialog = statistics(page);
		await dialog.getByRole('tab', { name: 'Leaderboard' }).click();
		const podium = dialog.getByTestId('podium');
		await expect(podium.getByRole('listitem')).toHaveCount(3);
		await expect(podium.getByRole('listitem').nth(2)).toContainText('Third');
		await expect(dialog.getByText('and 2 more tied')).toBeVisible();
		await podium.getByRole('listitem').first().getByText('Exact points').click();
		await expect(podium.getByText('4,123.00 points')).toBeVisible();

		const table = dialog.getByRole('table', { name: 'Ranking' });
		// Three people share rank 3 by exact points.
		await expect(table.getByRole('row', { name: /^3 .*Jonas Kranz/ })).toBeVisible();
		await expect(table.getByRole('row', { name: /^3 .*Mara Roth/ })).toBeVisible();
		await expect(table.getByRole('row', { name: /Scenario admin \(You\)/ })).toBeVisible();
		await expect(dialog.getByText('1–25 of 37')).toBeVisible();
		await dialog.getByRole('button', { name: 'Next page' }).click();
		await expect(dialog.getByText('26–37 of 37')).toBeVisible();
		await expect(table.getByRole('row', { name: /^26 / })).toBeVisible();

		await dialog.getByLabel('Ranked by').selectOption('acceptance');
		await expect(dialog.getByText('1–25 of 37')).toBeVisible();
		await expect(table.getByRole('row', { name: /Mara Roth 100\.0% 199 of 199/ })).toBeVisible();
		await expect(podium).toContainText('199 of 199 accepted');
		await expect(podium).not.toContainText('Exact points');
		await dialog.getByLabel('Ranked by').selectOption('streak');
		await expect(podium).toContainText('12 days');
		await expect(table.getByRole('columnheader')).toHaveCount(3);
	});

	test('a score the server cannot read says so, and other rankings still work', async ({
		page
	}) => {
		await page.goto('/datasets/robots/inspect?scenario=statsUnsupported&stats=robots');
		const dialog = statistics(page);
		await dialog.getByRole('tab', { name: 'Leaderboard' }).click();
		await expect(dialog.getByRole('heading', { name: 'Scores can’t be shown' })).toBeVisible();
		await dialog.getByLabel('Ranked by').selectOption('labeled');
		await expect(dialog.getByTestId('podium')).toContainText('640');
	});

	test('activity shows daily counts through the chart and date picker without a table', async ({
		page
	}) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&stats=robots');
		const dialog = statistics(page);
		await dialog.getByRole('tab', { name: 'Activity' }).click();
		await expect(dialog.getByLabel('Period')).toHaveValue('overall');
		await dialog.getByLabel('Period').selectOption('month');
		await expect(
			dialog.getByRole('img', { name: /Daily confirmed items over 31 days/ })
		).toBeVisible();
		const activity = dialog.getByTestId('activity-tab');
		await expect(activity.getByRole('table')).toHaveCount(0);
		await expect(activity.getByText('Activity by UTC day')).toHaveCount(0);
		await dialog.getByLabel('Period').selectOption('week');
		const day = dialog.getByLabel('Inspect UTC day');
		await expect(day).toHaveAttribute('min', '2026-05-27');
		await expect(day).toHaveValue('2026-06-02');
	});

	test('bars, calendar and day controls inspect the same UTC date', async ({ page }) => {
		await page.goto('/datasets?scenario=dataAdmin&stats=robots');
		const dialog = statistics(page);
		await dialog.getByRole('tab', { name: 'Activity' }).click();
		await dialog.getByLabel('Period').selectOption('week');
		const day = dialog.getByLabel('Inspect UTC day');
		const bars = dialog.getByRole('img', { name: /Daily confirmed items over 7 days/ });
		await bars.hover({ position: { x: 1, y: 20 } });
		await expect(day).toHaveValue('2026-05-27');
		await expect(dialog.getByRole('button', { name: 'Previous day' })).toBeDisabled();
		await dialog.getByRole('button', { name: 'Next day' }).press('Enter');
		await expect(day).toHaveValue('2026-05-28');
		await dialog
			.getByRole('region', { name: 'UTC activity calendar' })
			.getByText('Calendar', { exact: true })
			.click();
		await dialog.getByTitle(/^2026-05-31 ·/).hover();
		await expect(day).toHaveValue('2026-05-31');
		await dialog.getByTitle(/^2026-06-01 ·/).hover();
		await day.hover();
		await expect(day).toHaveValue('2026-06-01');
		await dialog.getByRole('radio', { name: 'Contributor history' }).click();
		const date = dialog.getByLabel('History day (UTC)');
		await date.fill('2026-05-27');
		await dialog.getByRole('button', { name: 'Previous day' }).press('Enter');
		await expect(date).toHaveValue('2026-05-26');
		await expect(dialog.getByText('Opening balance before 2026-05-27 UTC')).toBeVisible();
		await expect(dialog.getByRole('button', { name: 'Previous day' })).toBeDisabled();
	});

	test('a failed contributor read retires its siblings before retry, reselection and leaving Activity', async ({
		page
	}) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&stats=robots');
		const dialog = statistics(page);
		await dialog.getByRole('tab', { name: 'Activity' }).click();
		await dialog.getByRole('radio', { name: 'Contributor history' }).click();
		await expect(
			dialog.getByRole('list', { name: 'Contributor values on selected day' })
		).toBeVisible();
		await dialog.getByText('Compare contributors (3 selected)').click();
		const probe = await page.evaluateHandle(() => {
			const send = window.fetch.bind(window);
			const pending = new Map<Request, (response: Response) => void>();
			let peak = 0;
			window.fetch = async (input, init) => {
				if (
					!(input instanceof Request) ||
					!new URL(input.url).pathname.endsWith('/statistics/chart')
				)
					return send(input, init);
				try {
					return await new Promise<Response>((resolve, reject) => {
						input.signal.throwIfAborted();
						input.signal.addEventListener(
							'abort',
							() => reject(new DOMException('Chart canceled', 'AbortError')),
							{
								once: true
							}
						);
						pending.set(input, resolve);
						peak = Math.max(peak, pending.size);
					});
				} finally {
					pending.delete(input);
				}
			};
			return {
				counts: () => ({ active: pending.size, peak }),
				failOne: () => pending.values().next().value!(new Response(null, { status: 500 }))
			};
		});
		const counts = () => probe.evaluate((probe) => probe.counts());
		await dialog.getByRole('button', { name: 'Select all 37' }).click();
		async function failBatch() {
			await expect.poll(counts).toEqual({ active: 4, peak: 4 });
			await probe.evaluate((probe) => probe.failOne());
			await expect(dialog.getByRole('alert')).toHaveText('Contributor history unavailable.');
			expect(await counts()).toEqual({ active: 0, peak: 4 });
		}
		await failBatch();
		await dialog.getByRole('button', { name: 'Retry' }).click();
		await failBatch();
		await dialog.getByRole('checkbox').first().uncheck();
		await expect.poll(counts).toEqual({ active: 4, peak: 4 });
		await dialog.getByRole('tab', { name: 'Progress' }).click();
		await expect.poll(counts).toEqual({ active: 0, peak: 4 });
	});
	test('compares the period’s ranked contributors and preserves the period across tabs', async ({
		page
	}) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&stats=robots');
		const dialog = statistics(page);
		await dialog.getByRole('tab', { name: 'Leaderboard' }).click();
		await dialog.getByLabel('Period').selectOption('week');
		await dialog.getByRole('tab', { name: 'Activity' }).click();
		await expect(dialog.getByLabel('Period')).toHaveValue('week');
		await dialog.getByRole('radio', { name: 'Contributor history' }).click();
		const legend = dialog.getByRole('list', { name: 'Contributor values on selected day' });
		await expect(legend.getByRole('listitem')).toHaveCount(3);
		await dialog.getByText('Compare contributors (3 selected)').click();
		await dialog.getByRole('searchbox').fill('mARA');
		await expect(dialog.getByRole('checkbox')).toHaveCount(1);
		await dialog.getByRole('button', { name: 'Select all 37' }).click();
		await expect(legend.getByRole('listitem')).toHaveCount(37);
		await dialog.getByRole('button', { name: 'Clear selection' }).click();
		await dialog.getByRole('checkbox', { name: 'Mara Roth' }).check();
		await expect(legend.getByRole('listitem')).toHaveCount(1);
		await expect(legend).toContainText('Mara Roth');
		await dialog.getByLabel('History metric').selectOption('acceptance');
		await expect(legend.getByRole('listitem')).toHaveCount(3);
		await dialog.getByLabel('History day (UTC)').fill('2026-05-28');
		await expect(legend).toContainText('%');
		await dialog.getByRole('radio', { name: 'Calendar' }).click();
		await dialog.getByRole('radio', { name: 'Contributor', exact: true }).click();
		await dialog.getByRole('combobox', { name: 'Contributor', exact: true }).selectOption('mara');
		const day = dialog.getByLabel('Inspect UTC day');
		await day.fill('2026-05-29');
		await expect(day).toHaveValue('2026-05-29');
		await dialog.getByLabel('Period').selectOption('today');
		await dialog.getByRole('tab', { name: 'Leaderboard' }).click();
		await expect(dialog.getByLabel('Period')).toHaveValue('today');
	});
	test('keyboard: tabs move with arrow keys and Escape returns focus to the opener', async ({
		page
	}) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin');
		const opener = page
			.getByRole('banner')
			.getByRole('button', { name: 'Statistics', exact: true });
		await opener.click();
		const dialog = statistics(page);
		await dialog.getByRole('tab', { name: 'Progress' }).focus();
		await page.keyboard.press('ArrowRight');
		await expect(dialog.getByRole('tab', { name: 'Leaderboard' })).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(dialog.getByTestId('leaderboard-tab')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
		await expect(opener).toBeFocused();
	});
});

for (const viewport of viewports) {
	test.describe(`statistics at ${viewport.name}`, () => {
		test.use({
			viewport: { width: viewport.width, height: viewport.height },
			deviceScaleFactor: viewport.deviceScaleFactor
		});

		test('every view fits without horizontal scrolling', async ({ page }) => {
			await page.goto('/datasets/robots/inspect?scenario=dataAdmin&stats=robots');
			const dialog = statistics(page);
			await expect(dialog.getByTestId('progress-headline')).toBeVisible();
			const title = dialog.getByRole('heading', { name: 'Statistics', exact: true });
			expect(await title.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
			const overflow = () => page.evaluate(contentOverflow, '[role="dialog"]');
			expect(await overflow()).toBeLessThanOrEqual(0);
			await dialog.getByRole('tab', { name: 'Leaderboard' }).click();
			await expect(dialog.getByTestId('podium')).toBeVisible();
			expect(await overflow()).toBeLessThanOrEqual(0);
			await dialog.getByRole('tab', { name: 'Activity' }).click();
			await expect(dialog.getByTestId('activity-tab').getByText('Daily activity')).toBeVisible();
			expect(await overflow()).toBeLessThanOrEqual(0);
			await expect(dialog.getByRole('region', { name: 'UTC activity calendar' })).toBeVisible();
			await dialog.getByRole('radio', { name: 'Contributor history' }).click();
			await expect(
				dialog.getByRole('list', { name: 'Contributor values on selected day' })
			).toBeVisible();
			await dialog.getByText('Compare contributors (3 selected)').click();
			await expect(dialog.getByRole('searchbox')).toBeVisible();
			expect(await overflow()).toBeLessThanOrEqual(0);
		});
	});
}
