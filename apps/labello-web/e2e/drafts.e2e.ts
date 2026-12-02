import { expect, test, type Page } from '@playwright/test';

// Package 29 journeys against MSW scenarios: device drafts in real Chromium
// IndexedDB, draft protection (D12), save indicators, late acknowledgements,
// pending navigation, the unload barrier and explicit takeover. Network
// conditions change through the development-only `window.labelloScenario`.

const workspace = '/datasets/ds/annotate?workflow=bounding_box:pixel';

async function open(page: Page, scenario: string) {
	await page.goto(`${workspace}&scenario=${scenario}`);
	await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
	await expect(page.getByLabel('Left')).toBeEnabled();
}

const saveStatus = (page: Page) => page.getByTestId('save-status');

/** Set a scenario network control in the page. */
function control(page: Page, name: 'offline' | 'holdSaves' | 'commandsOffline', value: boolean) {
	return page.evaluate(
		([key, next]) => {
			const controls = window.labelloScenario;
			if (!controls) throw new Error('scenario mode is not active');
			controls[key] = next;
		},
		[name, value] as const
	);
}

/**
 * Observe the draft store: count reads, optionally fail the first one, and
 * record the box `x` of every write whose transaction committed (W02-D12).
 */
async function probeDrafts(page: Page, failFirstRead: boolean) {
	await page.addInitScript((fail) => {
		// eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own receiver
		const get = IDBObjectStore.prototype.get;
		// eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own receiver
		const put = IDBObjectStore.prototype.put;
		const probe = { reads: 0, committed: [] as number[] };
		(window as unknown as { draftProbe: typeof probe }).draftProbe = probe;
		IDBObjectStore.prototype.get = function (this: IDBObjectStore, key) {
			if (this.name === 'drafts' && typeof key === 'string' && key.startsWith('draft/')) {
				probe.reads += 1;
				if (fail && probe.reads === 1) {
					throw new DOMException('fixture read failure', 'UnknownError');
				}
			}
			return get.call(this, key);
		};
		IDBObjectStore.prototype.put = function (this: IDBObjectStore, value, key) {
			if (this.name === 'drafts') {
				const x = (value as { payload?: { geometry?: { x?: number } } }).payload?.geometry?.x;
				this.transaction.addEventListener('complete', () => {
					if (typeof x === 'number') probe.committed.push(x);
				});
			}
			return put.call(this, value, key);
		};
	}, failFirstRead);
	return {
		reads: () =>
			page.evaluate(
				() => (window as unknown as { draftProbe: { reads: number } }).draftProbe.reads
			),
		committed: () =>
			page.evaluate(
				() => (window as unknown as { draftProbe: { committed: number[] } }).draftProbe.committed
			)
	};
}

for (const fail of [false, true]) {
	test(`${fail ? 'd12' : 'd12-control'}: an edit is committed on this device${fail ? ' after Retry recovers a failed read' : ''}`, async ({
		page
	}) => {
		const probe = await probeDrafts(page, fail);
		await page.goto(`${workspace}&scenario=claimed`);
		await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
		await expect.poll(probe.reads).toBeGreaterThan(0);
		if (fail) {
			const dialog = page.getByRole('dialog', { name: 'Cannot protect this draft' });
			await expect(dialog).toBeVisible();
			await expect(dialog).toContainText('rely on the server alone');
			await expect(page.getByLabel('Left')).toBeDisabled();
			await dialog.getByRole('button', { name: 'Retry' }).click();
			await expect.poll(probe.reads).toBeGreaterThanOrEqual(2);
		}
		await page.getByLabel('Left').fill('37');
		await expect(saveStatus(page)).toHaveText('Saved on this device');
		await expect.poll(probe.committed).toContain(0.37);
	});
}

test('continuing without local protection is explicit, and the unload barrier guards unsaved input', async ({
	page
}) => {
	const probe = await probeDrafts(page, true);
	await page.goto(`${workspace}&scenario=claimed`);
	await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
	const dialog = page.getByRole('dialog', { name: 'Cannot protect this draft' });
	await dialog.getByRole('button', { name: 'Continue without local protection' }).click();
	await control(page, 'offline', true);
	await page.getByLabel('Left').fill('41');
	await expect(saveStatus(page)).toHaveText('Not saved on this device');
	await expect(
		page.getByRole('alert').filter({ hasText: 'isn’t saving your changes' })
	).toBeVisible({ timeout: 5_000 });
	expect(await probe.committed()).toEqual([]);

	// Closing the tab now would lose the edit: the browser asks first.
	let asked = 0;
	page.on('dialog', (prompt) => {
		if (prompt.type() === 'beforeunload') asked += 1;
		void prompt.dismiss();
	});
	await page.close({ runBeforeUnload: true });
	await expect.poll(() => asked).toBe(1);
});

test('offline edits stay on this device, no unload prompt, and are restored after a reload', async ({
	page
}) => {
	await open(page, 'claimed');
	await control(page, 'offline', true);
	await page.getByLabel('Left').fill('12.5');
	await expect(saveStatus(page)).toHaveText('Saved on this device');
	await expect(
		page.getByRole('alert').filter({ hasText: 'Your changes are saved on this device' })
	).toBeVisible({ timeout: 5_000 });

	let asked = 0;
	page.on('dialog', (prompt) => {
		asked += 1;
		void prompt.accept();
	});
	// Reloading starts a new scenario server: online again, nothing saved there.
	await page.reload();
	expect(asked).toBe(0);
	await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
	await expect(page.getByText('Restored unsaved changes').first()).toBeVisible();
	await expect(page.getByLabel('Left')).toHaveValue('12.5');
	await expect(saveStatus(page)).toHaveText('Saved to server');

	// Discard returns to the version before the restore, and saves that too.
	await page.getByRole('button', { name: 'Discard' }).click();
	await expect(page.getByLabel('Left')).toHaveValue('10.0');
	await expect(saveStatus(page)).toHaveText('Saved to server');
});

test('a conflict dismissed with Escape still asks before leaving', async ({ page }) => {
	await open(page, 'claimed');
	await control(page, 'offline', true);
	await page.getByLabel('Left').fill('12.5');
	await expect(saveStatus(page)).toHaveText('Saved on this device');
	// The server content moves on since this record was written.
	await page.evaluate(
		() =>
			new Promise<void>((resolve, reject) => {
				const open = indexedDB.open('labello-drafts');
				open.onerror = () => reject(new Error('open failed'));
				open.onsuccess = () => {
					const tx = open.result.transaction('drafts', 'readwrite');
					const store = tx.objectStore('drafts');
					const all = store.getAll();
					all.onsuccess = () => {
						for (const value of all.result as { base: string }[]) {
							store.put({ ...value, base: 'the server moved on' });
						}
					};
					tx.oncomplete = () => {
						open.result.close();
						resolve();
					};
				};
			})
	);
	page.on('dialog', (prompt) => void prompt.accept());
	await page.reload();
	await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
	const choice = page.getByRole('dialog', { name: 'Keep your unsaved changes?' });
	await expect(choice).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(choice).toBeHidden();
	await page.getByRole('link', { name: 'Labello' }).click();
	const ask = page.getByRole('dialog', { name: 'Leave with unsaved changes?' });
	await expect(ask).toBeVisible({ timeout: 15_000 });
	await expect(ask).toContainText('waiting for you to keep, copy or discard them');
	await ask.getByRole('button', { name: 'Stay' }).click();
	await expect(page).toHaveURL(/\/annotate\?/);
});

test('a late acknowledgement never replaces newer edits', async ({ page }) => {
	const sent: string[] = [];
	page.on('request', (request) => {
		if (request.url().endsWith('/api/work/command')) {
			const body = request.postDataJSON() as {
				intent: { kind: string; draft?: { geometry: { x: number } } };
			};
			if (body.intent.kind === 'saveDraft') sent.push(String(body.intent.draft?.geometry.x));
		}
	});
	await open(page, 'claimed');
	await control(page, 'holdSaves', true);
	await page.getByLabel('Left').fill('20');
	await expect.poll(() => page.evaluate(() => window.labelloScenario?.committedSaves())).toBe(1);
	await page.getByLabel('Left').fill('30');
	// On the device, and the first save still unanswered: never "Saved to server" yet.
	await expect(saveStatus(page)).toHaveAttribute('data-save-state', 'device');
	await expect(saveStatus(page)).toContainText('Saving to server');
	await control(page, 'holdSaves', false);
	await page.evaluate(() => window.labelloScenario?.releaseSaves());
	await expect(page.getByLabel('Left')).toHaveValue('30');
	await expect(saveStatus(page)).toHaveText('Saved to server');
	expect(sent).toEqual(['0.2', '0.3']);
	await expect(page.getByLabel('Left')).toHaveValue('30');
});

test('leaving waits for the save in flight, then continues to where the user was going', async ({
	page
}) => {
	const leaves: string[] = [];
	page.on('request', (request) => {
		if (request.url().endsWith('/api/work/leave')) leaves.push(request.url());
	});
	await open(page, 'claimed');
	await control(page, 'holdSaves', true);
	await page.getByLabel('Left').fill('25');
	await expect.poll(() => page.evaluate(() => window.labelloScenario?.committedSaves())).toBe(1);
	await page.getByRole('link', { name: 'Labello' }).click();
	await expect(page.getByTestId('leaving-status')).toHaveText(
		'Finishing your last change before leaving'
	);
	await expect(page).toHaveURL(/\/annotate\?/);
	expect(leaves).toEqual([]);
	await page.evaluate(() => window.labelloScenario?.releaseSaves());
	await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
	await expect.poll(() => leaves.length).toBe(1);
});

test('input saved nowhere asks before leaving; Stay keeps it', async ({ page }) => {
	await page.addInitScript(() => {
		// eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own receiver
		const put = IDBObjectStore.prototype.put;
		IDBObjectStore.prototype.put = function (this: IDBObjectStore, value, key) {
			if (this.name === 'drafts') throw new DOMException('fixture quota', 'QuotaExceededError');
			return put.call(this, value, key);
		};
	});
	await open(page, 'claimed');
	await control(page, 'offline', true);
	await page.getByLabel('Left').fill('33');
	await expect(saveStatus(page)).toHaveText('Couldn’t save on this device');
	await expect(
		page.getByRole('alert').filter({ hasText: 'Couldn’t save your changes on this device' })
	).toBeVisible();
	await page.getByRole('link', { name: 'Labello' }).click();
	const ask = page.getByRole('dialog', { name: 'Leave with unsaved changes?' });
	await expect(ask).toBeVisible({ timeout: 15_000 });
	await expect(ask.getByRole('button', { name: 'Stay' })).toBeFocused();
	await ask.getByRole('button', { name: 'Stay' }).click();
	await expect(page).toHaveURL(/\/annotate\?/);
	await expect(page.getByLabel('Left')).toHaveValue('33.0');
	await page.getByRole('link', { name: 'Labello' }).click();
	await page
		.getByRole('dialog', { name: 'Leave with unsaved changes?' })
		.getByRole('button', { name: 'Leave anyway' })
		.click();
	await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
});

test('an object open in another tab is read-only until Take over', async ({ page }) => {
	await page.goto(`${workspace}&scenario=otherTab`);
	await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
	await expect(page.getByRole('heading', { name: 'Open in another tab' })).toBeVisible();
	await expect(page.getByLabel('Left')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Confirm & next' })).toHaveAttribute(
		'aria-disabled',
		'true'
	);
	await page.getByRole('button', { name: 'Take over' }).click();
	await expect(page.getByLabel('Left')).toBeEnabled();
	await page.getByLabel('Left').fill('15');
	await expect(saveStatus(page)).toHaveText('Saved on this device');
});

// --- Review regressions: no edit is lost or silently overwritten -------------

test('a lost confirmation reply locks the box until Retry learns the outcome', async ({ page }) => {
	await open(page, 'duplicateReceipt');
	await page.getByLabel('Left').fill('20');
	await expect(saveStatus(page)).toHaveText(/Saved on this device|Saved to server/);
	await page.getByRole('button', { name: 'Confirm & next' }).click();
	const unknown = page.getByRole('alert').filter({ hasText: 'confirmation isn’t recorded yet' });
	await expect(unknown).toBeVisible();
	await expect(page.getByLabel('Left')).toBeDisabled();
	await expect(page.getByLabel('Left')).toHaveValue('20.0');
	await unknown.getByRole('button', { name: 'Retry' }).click();
	await expect(page.getByRole('heading', { name: 'Objects are almost ready' })).toBeVisible();
});

test('leaving while commands fail asks first: the server lacks the edit this device holds', async ({
	page
}) => {
	await open(page, 'claimed');
	await control(page, 'commandsOffline', true);
	await page.getByLabel('Left').fill('38');
	await expect(saveStatus(page)).toHaveText('Saved on this device');
	// Leaving gives the object up, and its device record is only restored for this assignment.
	await page.getByRole('link', { name: 'Labello' }).click();
	const ask = page.getByRole('dialog', { name: 'Leave with unsaved changes?' });
	await expect(ask).toBeVisible({ timeout: 15_000 });
	await expect(ask).toContainText('haven’t reached the server');
	await ask.getByRole('button', { name: 'Stay' }).click();
	await expect(page.getByLabel('Left')).toHaveValue('38.0');
	// Once the server is back, leaving sends the edit first and asks nothing.
	await control(page, 'commandsOffline', false);
	await page.getByRole('link', { name: 'Labello' }).click();
	await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
});

test('signing out with an edit the server lacks goes through the shell’s prompt', async ({
	page
}) => {
	const logouts: string[] = [];
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === '/api/logout') logouts.push(request.method());
	});
	await open(page, 'claimed');
	await control(page, 'commandsOffline', true);
	await page.getByLabel('Left').fill('38');
	await expect(saveStatus(page)).toHaveText('Saved on this device');

	const account = page.getByRole('banner').getByRole('button', { name: /Scenario annotator/ });
	await account.click();
	await page.getByRole('menuitem', { name: 'Sign out' }).click();
	const ask = page.getByRole('dialog', { name: 'Sign out before your work is saved?' });
	await expect(ask).toBeVisible();
	await expect(ask).toContainText('Some changes in this tab aren’t saved yet.');
	await ask.getByRole('button', { name: 'Stay signed in' }).click();
	await expect(ask).toHaveCount(0);
	await expect(page).toHaveURL(/\/annotate\?/);
	await expect(page.getByLabel('Left')).toHaveValue('38.0');
	expect(logouts).toEqual([]);

	// Signing out anyway is the user's explicit choice; the device keeps the edit.
	await account.click();
	await page.getByRole('menuitem', { name: 'Sign out' }).click();
	await ask.getByRole('button', { name: 'Sign out anyway' }).click();
	await expect(page).toHaveURL(/\/login$/);
	expect(logouts).toEqual(['POST']);
});
