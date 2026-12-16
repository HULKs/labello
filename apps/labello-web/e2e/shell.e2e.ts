import { expect, test, type Page } from '@playwright/test';

/** Requests to `path` this page sends, counted as they leave. */
function counter(page: Page, path: RegExp) {
	const seen = { count: 0 };
	page.on('request', (request) => {
		// Reserving the queue ahead opens nothing.
		if (/"prefetch":true/.test(request.postData() ?? '')) return;
		if (path.test(new URL(request.url()).pathname)) seen.count += 1;
	});
	return seen;
}

const accountButton = (page: Page, name: string) =>
	page.getByRole('button', { name: `Account: ${name}` });

async function signInLocally(page: Page) {
	await page.getByRole('button', { name: 'Sign in as local administrator' }).click();
}

async function signOut(page: Page, name: string) {
	await accountButton(page, name).click();
	await page.getByRole('menuitem', { name: 'Sign out' }).click();
	await expect(page).toHaveURL(/\/login$/);
}

test.describe('role gates', () => {
	test('a reviewer sees only the screens their role reaches', async ({ page }) => {
		const work = counter(page, /^\/api\/work\//);
		await page.goto('/datasets/ds/annotate?workflow=bounding_box:pixel&scenario=reviewerOnly');
		await expect(
			page.getByRole('heading', { name: 'Annotate isn’t open to you in Pitch frames' })
		).toBeVisible();
		const nav = page.getByRole('navigation', { name: 'Dataset' });
		await expect(nav.getByRole('link', { name: 'Review' })).toBeVisible();
		await expect(nav.getByRole('link', { name: 'Inspect' })).toBeVisible();
		await expect(nav.getByRole('link', { name: 'Annotate' })).toHaveCount(0);
		await expect(nav.getByRole('link', { name: 'Admin' })).toHaveCount(0);
		// A gated workspace is never mounted, so nothing reached the work routes.
		expect(work.count).toBe(0);

		await nav.getByRole('link', { name: 'Review' }).click();
		await expect(page.getByRole('heading', { name: 'Review', level: 1 })).toBeVisible();
		await expect(nav.getByRole('link', { name: 'Review' })).toHaveAttribute('aria-current', 'page');

		await page.goto('/datasets/ds/admin/people');
		await expect(
			page.getByRole('heading', { name: 'Admin isn’t open to you in Pitch frames' })
		).toBeVisible();
		await page.goto('/datasets/new');
		await expect(
			page.getByRole('heading', { name: 'Only server administrators can create datasets' })
		).toBeVisible();
	});

	test('an unknown and a hidden dataset read the same', async ({ page }) => {
		await page.goto('/datasets/secret/inspect?scenario=claimed');
		await expect(
			page.getByRole('heading', { name: 'This dataset isn’t available to you' })
		).toBeVisible();
		await page.getByRole('link', { name: 'Go to datasets' }).click();
		await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
		// The retired role reaches Inspect only.
		const archive = page.getByRole('navigation', { name: 'Open Archive 2025' });
		await expect(archive.getByRole('link')).toHaveText(['Inspect']);
	});

	test('opening a dataset lands on the first screen its roles reach', async ({ page }) => {
		await page.goto('/datasets/ds?scenario=reviewerOnly');
		await expect(page).toHaveURL(/\/datasets\/ds\/review$/);
		// Admin is not among the reviewer's screens, so it does not even redirect.
		await page.goto('/datasets/ds/admin');
		await expect(page).toHaveURL(/\/datasets\/ds\/admin$/);
		await expect(
			page.getByRole('heading', { name: 'Admin isn’t open to you in Pitch frames' })
		).toBeVisible();
	});
});

test.describe('sign-in', () => {
	test('a deep link survives sign-in and only advertised methods are offered', async ({ page }) => {
		await page.goto('/datasets/ds/annotate?workflow=bounding_box:pixel&scenario=signedOut');
		await expect(page).toHaveURL(/\/login\?next=/);
		expect(new URL(page.url()).searchParams.get('next')).toBe(
			'/datasets/ds/annotate?workflow=bounding_box:pixel&scenario=signedOut'
		);
		await expect(page.getByRole('heading', { name: 'Sign in to Labello' })).toBeVisible();
		await expect(page.getByRole('link', { name: 'Sign in with GitHub' })).toHaveCount(0);
		await signInLocally(page);
		await expect(page).toHaveURL(
			'/datasets/ds/annotate?workflow=bounding_box:pixel&scenario=signedOut'
		);
		await expect(page.getByRole('heading', { name: 'Nothing reserved for you yet' })).toBeVisible();
		// The sign-in page is gone from history: Back does not return to it.
		await page.goBack();
		await expect(page).not.toHaveURL(/\/login/);
	});

	test('About is open before sign-in', async ({ page }) => {
		await page.goto('/about?scenario=signedOut');
		await expect(page.getByRole('heading', { name: 'About Labello' })).toBeVisible();
		await expect(page.getByRole('heading', { name: 'This app' })).toBeVisible();
		await expect(page.getByText('scenario-web')).toBeVisible();
		await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
	});
});

test.describe('Statistics and Settings overlays', () => {
	test('Back closes Statistics and keeps the same object underneath', async ({ page }) => {
		const acquire = counter(page, /\/api\/work\/acquire$/);
		const display = counter(page, /\/api\/work\/display$/);
		await page.goto('/datasets/ds/annotate?workflow=bounding_box:pixel&scenario=claimed');
		await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
		const object = page.getByTestId('work-item');
		await expect(object).toBeVisible();

		const statistics = page
			.getByRole('banner')
			.getByRole('button', { name: 'Statistics', exact: true });
		await statistics.click();
		const dialog = page.getByRole('dialog', { name: 'Statistics' });
		await expect(dialog).toBeVisible();
		await expect(dialog.getByLabel('Statistics scope')).toHaveAttribute('title', 'Pitch frames');
		await expect(page).toHaveURL(/[?&]stats=ds/);

		await page.goBack();
		await expect(dialog).toHaveCount(0);
		await expect(page).toHaveURL(
			'/datasets/ds/annotate?workflow=bounding_box:pixel&scenario=claimed'
		);
		await expect(object).toBeVisible();
		await expect(page.getByRole('button', { name: 'Confirm & next' })).toHaveAttribute(
			'aria-disabled',
			'false'
		);
		await expect(statistics).toBeFocused();
		// The workspace never remounted: nothing was claimed or displayed again.
		expect({ acquire: acquire.count, display: display.count }).toEqual({ acquire: 1, display: 1 });

		// Escape leaves the same way.
		await statistics.click();
		await expect(dialog).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
		await expect(page).toHaveURL(
			'/datasets/ds/annotate?workflow=bounding_box:pixel&scenario=claimed'
		);
		await expect(statistics).toBeFocused();
		expect(display.count).toBe(1);
	});

	test('a linked Settings overlay closes without leaving the page', async ({ page }) => {
		await page.goto('/datasets?settings&scenario=claimed');
		const dialog = page.getByRole('dialog', { name: 'Settings' });
		await expect(dialog).toBeVisible();
		const length = await page.evaluate(() => history.length);
		await dialog.getByRole('button', { name: 'Close' }).click();
		await expect(dialog).toHaveCount(0);
		await expect(page).toHaveURL('/datasets?scenario=claimed');
		expect(await page.evaluate(() => history.length)).toBe(length);
		await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
	});

	test('closing an overlay keeps the work scrolled where it was', async ({ page }) => {
		await page.setViewportSize({ width: 1024, height: 320 });
		await page.goto('/datasets/ds/annotate?workflow=bounding_box:pixel&scenario=claimed');
		await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
		await expect(page.getByTestId('work-item')).toBeVisible();
		const scrollable = await page.evaluate(
			() => document.documentElement.scrollHeight - window.innerHeight
		);
		expect(scrollable).toBeGreaterThan(40);
		await page.evaluate((y) => window.scrollTo(0, y), scrollable);
		const before = await page.evaluate(() => window.scrollY);
		expect(before).toBeGreaterThan(0);

		// Clicked in place: Playwright would first scroll the opener into view.
		await page.evaluate(() =>
			document.querySelector<HTMLButtonElement>('header button[aria-label="Statistics"]')!.click()
		);
		const dialog = page.getByRole('dialog', { name: 'Statistics' });
		await expect(dialog).toBeVisible();
		await dialog.getByRole('button', { name: 'Close' }).click();
		await expect(dialog).toHaveCount(0);
		await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);
		await page.waitForTimeout(300);
		expect(await page.evaluate(() => window.scrollY)).toBe(before);
	});
});

test.describe('one event stream per browser', () => {
	test('a second tab follows the first, and takes over when it closes', async ({ context }) => {
		const first = await context.newPage();
		const firstStreams = counter(first, /\/api\/events$/);
		await first.goto('/datasets?scenario=claimed');
		await expect(first.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();
		expect(firstStreams.count).toBe(1);

		const second = await context.newPage();
		const secondStreams = counter(second, /\/api\/events$/);
		await second.goto('/datasets?scenario=claimed');
		await expect(second.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();
		// The follower shares the leader's connection instead of opening its own.
		expect(secondStreams.count).toBe(0);

		await first.close();
		await expect.poll(() => secondStreams.count).toBe(1);
		await expect(second.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();
	});
});

test.describe('account changes', () => {
	test('signing out purges the account’s cached reads', async ({ page }) => {
		const catalog = counter(page, /\/api\/datasets$/);
		await page.goto('/datasets?scenario=twoAccounts');

		// Isolate the sign-in reads from the stream's opening resync. Either
		// may otherwise reach the catalog first and obscure a cached result.
		const releaseStream = await page.evaluateHandle(async () => {
			const held = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			void navigator.locks.request('labello.session-events', () => {
				held.resolve();
				return release.promise;
			});
			await held.promise;
			return release.resolve;
		});
		await signInLocally(page);
		await expect(accountButton(page, 'Scenario annotator')).toBeVisible();
		await expect(page.getByRole('heading', { name: 'Pitch frames' })).toBeVisible();
		expect(catalog.count).toBe(1);

		await signOut(page, 'Scenario annotator');
		await signInLocally(page);
		await expect(accountButton(page, 'Scenario admin')).toBeVisible();
		await expect(page.getByRole('heading', { name: 'Robot boxes' })).toBeVisible();
		await expect(page.getByRole('heading', { name: 'Pitch frames' })).toHaveCount(0);
		await expect(page.getByRole('link', { name: 'New dataset' })).toBeVisible();

		expect(catalog.count).toBe(2);

		// Back as the first account, well within the cache's freshness: the list is
		// read again because the first account's cache was purged at sign-out.
		await signOut(page, 'Scenario admin');
		await signInLocally(page);
		await expect(accountButton(page, 'Scenario annotator')).toBeVisible();
		await expect(page.getByRole('heading', { name: 'Pitch frames' })).toBeVisible();
		expect(catalog.count).toBe(3);
		await expect(page.getByRole('heading', { name: 'Robot boxes' })).toHaveCount(0);

		// The initial resync independently refreshes the active account.
		await releaseStream.evaluate((release) => release());
		await expect(page.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();
		await expect.poll(() => catalog.count).toBe(4);
		await expect(page.getByRole('heading', { name: 'Pitch frames' })).toBeVisible();
	});

	test('signing out in one tab signs out the other', async ({ context }) => {
		const first = await context.newPage();
		await first.goto('/datasets/ds/annotate?scenario=twoAccounts');
		await signInLocally(first);
		await expect(accountButton(first, 'Scenario annotator')).toBeVisible();

		const second = await context.newPage();
		await second.goto('/datasets?scenario=twoAccounts');
		await expect(accountButton(second, 'Scenario annotator')).toBeVisible();
		await signOut(second, 'Scenario annotator');

		await expect(first).toHaveURL(/\/login\?next=%2Fdatasets%2Fds%2Fannotate/);
		await expect(first.getByText('You signed out in another tab')).toBeVisible();
		await expect(second.getByText('You signed out in another tab')).toHaveCount(0);
	});

	test('signing out lands on plain /login even when a sibling announces first', async ({
		context
	}) => {
		const first = await context.newPage();
		await first.goto('/datasets/ds/annotate?scenario=twoAccounts');
		await signInLocally(first);
		await expect(accountButton(first, 'Scenario annotator')).toBeVisible();

		const second = await context.newPage();
		await second.goto('/datasets?scenario=twoAccounts');
		await expect(accountButton(second, 'Scenario annotator')).toBeVisible();

		// The signing-out tab's GET /me is held, so the sibling reads first,
		// finds the change unrecorded and announces it: a newer epoch than the
		// signing-out tab's own read.
		await second.evaluate(() => sessionStorage.setItem('labello.dev.hold.me', '1'));
		await accountButton(second, 'Scenario annotator').click();
		await second.getByRole('menuitem', { name: 'Sign out' }).click();
		await expect(first.getByText('You signed out in another tab')).toBeVisible();
		await second.evaluate(() => sessionStorage.removeItem('labello.dev.hold.me'));

		// The explicit sign-out still ends on /login without `next`.
		await expect(second).toHaveURL(/\/login$/);
		await second.waitForTimeout(500);
		await expect(second).toHaveURL(/\/login$/);
		await expect(second.getByText('You signed out in another tab')).toHaveCount(0);
	});

	test('a sibling hides the previous account until the server names the next one', async ({
		context
	}) => {
		const first = await context.newPage();
		await first.goto('/datasets?scenario=twoAccounts');
		await signInLocally(first);
		await expect(accountButton(first, 'Scenario annotator')).toBeVisible();

		const second = await context.newPage();
		await second.goto('/datasets?scenario=twoAccounts');
		await expect(accountButton(second, 'Scenario annotator')).toBeVisible();
		await expect(second.getByRole('heading', { name: 'Pitch frames' })).toBeVisible();
		// From now on the second tab cannot read `GET /me`.
		await second.evaluate(() => sessionStorage.setItem('labello.dev.unreachableSession', '1'));

		await signOut(first, 'Scenario annotator');
		// At once, before any answer: no account, no data, a neutral check.
		await expect(accountButton(second, 'Scenario annotator')).toHaveCount(0);
		await expect(second.getByRole('heading', { name: 'Pitch frames' })).toHaveCount(0);
		await expect(second.getByTestId('session-check')).toBeVisible();
		await expect(second.getByRole('link', { name: 'Sign in' })).toHaveCount(0);

		await signInLocally(first);
		await expect(accountButton(first, 'Scenario admin')).toBeVisible();
		// Every read fails, and the previous account still never comes back.
		await expect(second.getByText('Couldn’t check your session')).toBeVisible({
			timeout: 15_000
		});
		await expect(accountButton(second, 'Scenario annotator')).toHaveCount(0);
		await expect(second.getByRole('heading', { name: 'Pitch frames' })).toHaveCount(0);

		// A failed check waits for the person instead of asking again and again.
		const reads = counter(second, /\/api\/me$/);
		await second.waitForTimeout(1_000);
		expect(reads.count).toBeLessThanOrEqual(1);

		await second.evaluate(() => sessionStorage.removeItem('labello.dev.unreachableSession'));
		await second.getByRole('button', { name: 'Check again' }).click();
		await expect(accountButton(second, 'Scenario admin')).toBeVisible();
		const notice = second.getByTestId('account-notice');
		await expect(notice).toContainText('Scenario admin');
		await expect(notice).not.toContainText('Scenario annotator');
		await expect(second.getByRole('heading', { name: 'Robot boxes' })).toBeVisible();
		await expect(second.getByRole('heading', { name: 'Pitch frames' })).toHaveCount(0);
	});

	test('a /me answer requested before another tab signed out never confirms the session', async ({
		context
	}) => {
		const first = await context.newPage();
		await first.goto('/datasets?scenario=twoAccounts');
		await signInLocally(first);
		await expect(accountButton(first, 'Scenario annotator')).toBeVisible();

		// The second tab's first GET /me reaches the server now, but its answer is held.
		const second = await context.newPage();
		const reads = counter(second, /\/api\/me$/);
		await second.addInitScript(() => sessionStorage.setItem('labello.dev.hold.me', '1'));
		await second.goto('/datasets?scenario=twoAccounts');
		await expect.poll(() => reads.count).toBeGreaterThan(0);

		await signOut(first, 'Scenario annotator');
		await expect(second.getByTestId('session-check')).toBeVisible();
		// The sign-out started a new epoch: the held read is cancelled and a new
		// one is asked for. Releasing them must never bring the annotator back.
		const seenAnnotator = second
			.waitForSelector('role=button[name="Account: Scenario annotator"]', { timeout: 3_000 })
			.then(
				() => true,
				() => false
			);
		await second.evaluate(() => sessionStorage.removeItem('labello.dev.hold.me'));
		await expect(second).toHaveURL(/\/login\?next=%2Fdatasets/);
		expect(await seenAnnotator).toBe(false);
		await expect(second.getByRole('heading', { name: 'Pitch frames' })).toHaveCount(0);
	});

	test('sign-out waiting on a save that does not settle lets the user choose', async ({ page }) => {
		test.setTimeout(60_000);
		await page.goto('/datasets/ds/annotate?workflow=bounding_box:pixel&scenario=claimed');
		await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
		const confirm = page.getByRole('button', { name: 'Confirm & next' });
		await expect(confirm).toHaveAttribute('aria-disabled', 'false');
		await page.evaluate(() => sessionStorage.setItem('labello.dev.hold.confirm', '1'));
		await confirm.click();

		await accountButton(page, 'Scenario annotator').click();
		await page.getByRole('menuitem', { name: 'Sign out' }).click();
		const dialog = page.getByRole('dialog', { name: 'Sign out before your work is saved?' });
		await expect(dialog).toBeVisible({ timeout: 20_000 });
		await expect(dialog.getByText('Still saving…')).toBeVisible();
		await dialog.getByRole('button', { name: 'Keep waiting' }).click();
		await expect(dialog).toHaveCount(0);
		await expect(page).toHaveURL(/\/annotate/);

		// Once the confirmation lands, the sign-out goes ahead by itself.
		await page.evaluate(() => sessionStorage.removeItem('labello.dev.hold.confirm'));
		await expect(page).toHaveURL(/\/login$/);
	});

	test('a sign-out answered late never overrides the account the tab confirmed since', async ({
		context
	}) => {
		const first = await context.newPage();
		await first.goto('/datasets?scenario=twoAccounts');
		await signInLocally(first);
		await expect(accountButton(first, 'Scenario annotator')).toBeVisible();
		// The server signs the annotator out, but its answer is held.
		await first.evaluate(() => sessionStorage.setItem('labello.dev.hold.logout', '1'));
		await accountButton(first, 'Scenario annotator').click();
		await first.getByRole('menuitem', { name: 'Sign out' }).click();

		// Meanwhile another tab signs in as the admin, and this tab confirms it.
		const second = await context.newPage();
		await second.goto('/login?scenario=twoAccounts');
		await signInLocally(second);
		await expect(accountButton(second, 'Scenario admin')).toBeVisible();
		await expect(accountButton(first, 'Scenario admin')).toBeVisible();

		await first.evaluate(() => sessionStorage.removeItem('labello.dev.hold.logout'));
		await first.waitForTimeout(1_000);
		await expect(accountButton(first, 'Scenario admin')).toBeVisible();
		await expect(first).not.toHaveURL(/\/login/);
	});

	test('a sign-in answered late never overrides the account the tab confirmed since', async ({
		context
	}) => {
		const first = await context.newPage();
		await first.goto('/login?scenario=twoAccounts');
		// The server signs the annotator in, but its answer is held.
		await first.evaluate(() => sessionStorage.setItem('labello.dev.hold.login', '1'));
		await signInLocally(first);

		// Another tab finds the annotator, signs out and in again as the admin.
		const second = await context.newPage();
		await second.goto('/datasets?scenario=twoAccounts');
		await expect(accountButton(second, 'Scenario annotator')).toBeVisible();
		await signOut(second, 'Scenario annotator');
		await signInLocally(second);
		await expect(accountButton(second, 'Scenario admin')).toBeVisible();
		await expect(accountButton(first, 'Scenario admin')).toBeVisible();

		// The sign-in's answer arrives while this tab's next session read is
		// held: only that read may say who is signed in, so the tab checks.
		await first.evaluate(() => {
			sessionStorage.setItem('labello.dev.hold.me', '1');
			sessionStorage.removeItem('labello.dev.hold.login');
		});
		await expect(first.getByTestId('session-check')).toBeVisible();
		await first.waitForTimeout(1_000);
		await expect(accountButton(first, 'Scenario annotator')).toHaveCount(0);

		await first.evaluate(() => sessionStorage.removeItem('labello.dev.hold.me'));
		await expect(accountButton(first, 'Scenario admin')).toBeVisible();
		await expect(accountButton(first, 'Scenario annotator')).toHaveCount(0);
	});

	test('a sign-out never signs out the account another tab switched to meanwhile', async ({
		context
	}) => {
		const first = await context.newPage();
		const logouts = counter(first, /\/api\/logout$/);
		await first.goto('/datasets/ds/annotate?workflow=bounding_box:pixel&scenario=twoAccounts');
		await signInLocally(first);
		await expect(accountButton(first, 'Scenario annotator')).toBeVisible();
		await first.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
		const confirm = first.getByRole('button', { name: 'Confirm & next' });
		await expect(confirm).toHaveAttribute('aria-disabled', 'false');
		// The sign-out waits on a confirmation that is still on its way.
		await first.evaluate(() => sessionStorage.setItem('labello.dev.hold.confirm', '1'));
		await confirm.click();
		await accountButton(first, 'Scenario annotator').click();
		await first.getByRole('menuitem', { name: 'Sign out' }).click();

		// Meanwhile another tab switches the browser to a different account.
		const second = await context.newPage();
		await second.goto('/datasets?scenario=twoAccounts');
		await signOut(second, 'Scenario annotator');
		await signInLocally(second);
		await expect(accountButton(second, 'Scenario admin')).toBeVisible();

		await first.evaluate(() => sessionStorage.removeItem('labello.dev.hold.confirm'));
		const dialog = first.getByRole('dialog', { name: 'Sign out Scenario admin?' });
		await expect(dialog).toBeVisible();
		expect(logouts.count).toBe(0);
		await dialog.getByRole('button', { name: 'Stay signed in' }).click();
		await expect(accountButton(first, 'Scenario admin')).toBeVisible();
		await second.reload();
		await expect(accountButton(second, 'Scenario admin')).toBeVisible();
		expect(logouts.count).toBe(0);
	});

	test('a GitHub sign-in tells the other tabs when it returns', async ({ context }) => {
		const second = await context.newPage();
		await second.goto('/datasets?scenario=githubSignIn');
		await expect(second).toHaveURL(/\/login/);

		const first = await context.newPage();
		await first.goto('/datasets?scenario=githubSignIn');
		// The scenario completes the OAuth round trip at once and returns here.
		await first.getByRole('link', { name: 'Sign in with GitHub' }).click();
		await expect(accountButton(first, 'Scenario annotator')).toBeVisible();

		await expect(accountButton(second, 'Scenario annotator')).toBeVisible();
		await expect(second).toHaveURL(/\/datasets/);
	});

	test('a rejected sign-out re-reads the session in a new epoch before retrying', async ({
		context
	}) => {
		const first = await context.newPage();
		const logouts = counter(first, /\/api\/logout$/);
		await first.goto('/datasets?scenario=logoutRejected');
		await expect(accountButton(first, 'Scenario annotator')).toBeVisible();
		const second = await context.newPage();
		const siblingReads = counter(second, /\/api\/me$/);
		await second.goto('/datasets?scenario=logoutRejected');
		await expect(accountButton(second, 'Scenario annotator')).toBeVisible();
		const before = siblingReads.count;

		// The first tab's next GET /me is held across the CSRF rejection.
		await first.evaluate(() => sessionStorage.setItem('labello.dev.hold.me', '1'));
		await accountButton(first, 'Scenario annotator').click();
		await first.getByRole('menuitem', { name: 'Sign out' }).click();
		// The rejection is a session change: the tab checks, the sibling re-reads,
		// and the retry waits for a fresh answer.
		await expect(first.getByTestId('session-check')).toBeVisible();
		await expect.poll(() => siblingReads.count).toBeGreaterThan(before);
		await first.waitForTimeout(500);
		expect(logouts.count).toBe(1);

		await first.evaluate(() => sessionStorage.removeItem('labello.dev.hold.me'));
		await expect(
			first.getByRole('list', { name: 'Notifications' }).getByText('Couldn’t sign out')
		).toBeVisible();
		expect(logouts.count).toBe(2);
		await expect(accountButton(first, 'Scenario annotator')).toBeVisible();
	});

	test('a sign-in found later in the same epoch still reaches the other tabs', async ({
		context
	}) => {
		const first = await context.newPage();
		await first.clock.install();
		await first.goto('/datasets?scenario=githubSignIn');
		await expect(first).toHaveURL(/\/login/);
		// This tab's own sign-in and sign-out, each announced.
		await signInLocally(first);
		await expect(accountButton(first, 'Scenario annotator')).toBeVisible();
		await signOut(first, 'Scenario annotator');

		const second = await context.newPage();
		await second.goto('/datasets?scenario=githubSignIn');
		await expect(second).toHaveURL(/\/login/);
		// Signed in outside both tabs.
		await first.evaluate(() =>
			localStorage.setItem(
				'labello.dev.scenarioSession.githubSignIn',
				JSON.stringify({ signedIn: 0, logins: 2 })
			)
		);
		// The first tab reads GET /me again when it regains focus, in the epoch
		// of its own sign-out.
		await first.clock.fastForward('02:00');
		await first.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
		await expect(accountButton(first, 'Scenario annotator')).toBeVisible();
		await expect(accountButton(second, 'Scenario annotator')).toBeVisible();
	});

	test('a rejected sign-out keeps the tab signed in', async ({ page }) => {
		const logout = counter(page, /\/api\/logout$/);
		const me = counter(page, /\/api\/me$/);
		await page.goto('/datasets?scenario=logoutRejected');
		await expect(accountButton(page, 'Scenario annotator')).toBeVisible();
		const readsBefore = me.count;
		await accountButton(page, 'Scenario annotator').click();
		await page.getByRole('menuitem', { name: 'Sign out' }).click();
		await expect(
			page.getByRole('list', { name: 'Notifications' }).getByText('Couldn’t sign out')
		).toBeVisible();
		await expect(page).toHaveURL('/datasets?scenario=logoutRejected');
		await expect(accountButton(page, 'Scenario annotator')).toBeVisible();
		// One retry with a freshly read token, and the session checked before deciding.
		expect(logout.count).toBe(2);
		expect(me.count).toBeGreaterThan(readsBefore);

		await page.reload();
		await expect(accountButton(page, 'Scenario annotator')).toBeVisible();
	});
});

test.describe('a newer server build', () => {
	// ResizeObserver reports skipped notifications as window errors, not thrown exceptions.
	// Keep them across the reload so the check covers the entire pending confirmation.
	async function watchErrors(page: Page) {
		const errors: string[] = [];
		await page.exposeFunction('reportWindowError', (message: string) => errors.push(message));
		await page.addInitScript(() => {
			const { reportWindowError } = window as typeof window & {
				reportWindowError: (message: string) => void;
			};
			window.addEventListener('error', (event) => reportWindowError(event.message));
		});
		return errors;
	}

	test('the reload waits until the confirmation is saved', async ({ page }) => {
		const errors = await watchErrors(page);
		const events: string[] = [];
		page.on('load', () => events.push('load'));
		page.on('response', (response) => {
			if (response.url().endsWith('/api/work/command')) events.push('confirmed');
		});
		await page.goto('/datasets/ds/annotate?workflow=bounding_box:pixel&scenario=buildUpdate');
		await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
		const confirm = page.getByRole('button', { name: 'Confirm & next' });
		await expect(confirm).toHaveAttribute('aria-disabled', 'false');
		await confirm.click();

		// The release lands while the confirmation is still on its way.
		await expect(
			page.getByText('Labello was updated. This tab reloads as soon as your work is saved.')
		).toBeVisible();
		await expect(confirm).toBeInViewport({ ratio: 1 });
		expect(events).toEqual(['load']);
		await expect.poll(() => events, { timeout: 10_000 }).toEqual(['load', 'confirmed', 'load']);
		expect(errors).toEqual([]);
	});

	test('leaving the workspace and reloading by hand still wait for the confirmation', async ({
		page
	}) => {
		const errors = await watchErrors(page);
		const events: string[] = [];
		page.on('load', () => events.push('load'));
		page.on('response', (response) => {
			if (response.url().endsWith('/api/work/command')) events.push('confirmed');
		});
		page.on('requestfailed', (request) => {
			if (request.url().endsWith('/api/work/command')) events.push('aborted');
		});
		await page.goto('/datasets/ds/annotate?workflow=bounding_box:pixel&scenario=buildUpdate');
		await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
		const confirm = page.getByRole('button', { name: 'Confirm & next' });
		await expect(confirm).toHaveAttribute('aria-disabled', 'false');
		await confirm.click();

		await page.getByRole('link', { name: 'About this update' }).click();
		await expect(page.getByRole('heading', { name: 'About Labello' })).toBeVisible();
		await page.getByRole('button', { name: 'Reload now' }).click();
		// Leaving the workspace itself waits for the confirmation in flight
		// (pending navigation), so it may have landed already; it never aborts.
		await expect.poll(() => events, { timeout: 10_000 }).toEqual(['load', 'confirmed', 'load']);
		expect(errors).toEqual([]);
	});

	test('reloading by hand waits for a sign-out on its way', async ({ page }) => {
		const events: string[] = [];
		page.on('load', () => events.push('load'));
		page.on('response', (response) => {
			if (response.url().endsWith('/api/logout')) events.push('signedOut');
		});
		await page.goto('/datasets?scenario=buildStuck');
		await expect(page.getByRole('button', { name: 'Reload now' })).toBeVisible({
			timeout: 10_000
		});
		expect(events).toEqual(['load', 'load']);

		await page.evaluate(() => sessionStorage.setItem('labello.dev.hold.logout', '1'));
		await accountButton(page, 'Scenario annotator').click();
		await page.getByRole('menuitem', { name: 'Sign out' }).click();
		await page.getByRole('button', { name: 'Reload now' }).click();
		await page.waitForTimeout(1_000);
		expect(events).toEqual(['load', 'load']);

		await page.evaluate(() => sessionStorage.removeItem('labello.dev.hold.logout'));
		await expect
			.poll(() => events, { timeout: 10_000 })
			.toEqual(['load', 'load', 'signedOut', 'load']);
	});

	test('a tab that already reloaded for a build offers the reload instead of looping', async ({
		page
	}) => {
		let loads = 0;
		page.on('load', () => (loads += 1));
		await page.goto('/datasets?scenario=buildStuck');
		await expect(
			page.getByText('This tab still runs the previous version of Labello.')
		).toBeVisible({ timeout: 10_000 });
		await page.waitForTimeout(1_500);
		expect(loads).toBe(2);
		await expect(page.getByRole('button', { name: 'Reload now' })).toBeVisible();
	});
});

test.describe('keyboard and narrow screens', () => {
	test('the skip link is the first stop and reaches the work area', async ({ page }) => {
		await page.goto('/datasets?scenario=claimed');
		await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
		await page.keyboard.press('Tab');
		const skip = page.getByRole('link', { name: 'Skip to work area' });
		await expect(skip).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(page.getByRole('main', { name: 'Work area' })).toBeFocused();
	});

	test('at 644 CSS pixels the app bar fits and keeps destinations accessible', async ({ page }) => {
		await page.setViewportSize({ width: 644, height: 410 });
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin');
		await expect(page.getByRole('button', { name: 'Open navigation' })).toBeVisible();
		expect(
			await page.getByTestId('app-bar').evaluate((el) => el.scrollWidth - el.clientWidth)
		).toBeLessThanOrEqual(0);
	});
	test('on a phone the navigation drawer holds destinations and account', async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto('/datasets/ds/annotate?scenario=claimed');
		await expect(page.getByRole('navigation', { name: 'Dataset' })).toBeHidden();
		const menu = page.getByRole('button', { name: 'Open navigation' });
		await menu.click();
		const drawer = page.getByRole('dialog', { name: 'Navigation' });
		await expect(drawer.getByRole('link', { name: 'Annotate' })).toHaveAttribute(
			'aria-current',
			'page'
		);
		await expect(drawer.getByRole('button', { name: 'Sign out' })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(drawer).toHaveCount(0);
		await expect(menu).toBeFocused();
		const width = await page.evaluate(() => document.documentElement.scrollWidth);
		expect(width).toBeLessThanOrEqual(390);
	});
});
