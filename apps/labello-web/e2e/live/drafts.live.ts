import { failDraftWrites } from '../work';
import { expectBoxLeft, nudgeBox } from '../box';
import { takeoverDataset } from './upgraded';
import { expect, test, type Page, type Route } from '@playwright/test';
import { ok, signIn, signInAndSeed, taskId, uniqueDataset } from './seed';

// Package 29 journeys against a disposable real server: tab leases and
// takeover, device drafts in real IndexedDB across tabs and reloads, a lost
// network, a late acknowledgement, pending navigation, the unload barrier and
// a failed initial draft read (D12). No trace, video or HAR is recorded.

const workspace = (datasetId: string) => `/datasets/${datasetId}/annotate?workflow=${taskId}`;

async function startLabeling(page: Page, datasetId: string) {
	await page.goto(workspace(datasetId));
	await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
}

const saveStatus = (page: Page) => page.getByTestId('save-status');
test.use({ viewport: { width: 1440, height: 900 } });

/** The intent kind of a `/work/command` request, if it is one. */
function commandKind(route: Route): string | undefined {
	const body = route.request().postDataJSON() as { intent?: { kind?: string } } | null;
	return body?.intent?.kind;
}

/** Drop every draft save as a lost connection would, until the returned undo. */
async function loseSaves(page: Page) {
	const handler = (route: Route) =>
		commandKind(route) === 'saveDraft' ? route.abort('internetdisconnected') : route.continue();
	await page.route('**/api/work/command', handler);
	return () => page.unroute('**/api/work/command', handler);
}

/** Let draft saves commit on the server but hold their answers until released. */
async function holdSaves(page: Page) {
	let release: () => void = () => {};
	const released = new Promise<void>((done) => (release = done));
	let committed = 0;
	await page.route('**/api/work/command', async (route) => {
		if (commandKind(route) !== 'saveDraft') return route.continue();
		const response = await route.fetch();
		committed += 1;
		await released;
		await route.fulfill({ response });
	});
	return { release, committed: () => committed };
}

test('two tabs: the second takes over explicitly and offers the first tab’s unsaved edit, never applying it', async ({
	page,
	context
}) => {
	const datasetId = uniqueDataset('e2e-tabs');
	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	await expect(page.getByTestId('box-handles')).toBeVisible();
	// The edit never reaches the server: only this device has it.
	await loseSaves(page);
	await nudgeBox(page);
	await expect(saveStatus(page)).toHaveAttribute('data-save-state', 'device');

	const second = await context.newPage();
	await startLabeling(second, datasetId);
	await expect(second.getByRole('heading', { name: 'Open in another tab' })).toBeVisible();
	await expect(second.getByTestId('viewport')).toHaveAccessibleDescription(/View only/);
	await expect(second.getByRole('button', { name: 'Confirm & next' })).toHaveAttribute(
		'aria-disabled',
		'true'
	);
	await second.getByRole('button', { name: 'Take over' }).click();
	// The new lease opens at the server value; the first tab's edit is offered for recovery.
	await expect(second.getByTestId('box-handles')).toBeVisible();
	await expectBoxLeft(second, 400);
	await expect(second.getByText('Restored unsaved changes')).toHaveCount(0);
	const offered = stranded(second);
	await expect(
		offered.getByRole('heading', { name: 'Changes from an earlier session' })
	).toBeVisible();
	await expect(offered.getByTestId('stranded-values')).toHaveText(
		'Left 25.6%, Top 25.0%, Width 50.0%, Height 50.0%'
	);

	// The first tab hears about the takeover and stops editing.
	await expect(page.getByRole('heading', { name: 'Open in another tab' })).toBeVisible();
	await expect(page.getByTestId('viewport')).toHaveAccessibleDescription(/View only/);

	// Recovery must leave both its own actions and the active editor usable.
	await second.setViewportSize({ width: 320, height: 320 });
	const discard = offered.getByRole('button', { name: 'Discard my changes' });
	for (const action of [offered.getByRole('button', { name: 'Copy my changes' }), discard]) {
		await action.focus();
		await expect(action).toBeInViewport({ ratio: 0.9 });
	}
	// A refused clipboard must leave both the values and the next action reachable.
	await second.evaluate(() => {
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: {
				writeText: () => {
					return Promise.reject(new DOMException('Denied', 'NotAllowedError'));
				}
			}
		});
	});
	await offered.getByRole('button', { name: 'Copy my changes' }).press('Enter');
	await expect(offered.getByText(/Couldn’t copy/)).toBeVisible();
	await expect(offered.getByTestId('stranded-values')).toBeVisible();
	await second.keyboard.press('Tab');
	await expect(discard).toBeFocused();
	await discard.click({ trial: true });
	await discard.press('Enter');
	await second.getByRole('button', { name: 'Keep them' }).press('Escape');
	await expect(discard).toBeFocused();
	await expect(discard).toBeInViewport({ ratio: 0.9 });
	await expect(second.getByTestId('box-handles')).toBeVisible();
	await expect(second.getByRole('button', { name: 'Confirm & next' })).toHaveAttribute(
		'aria-disabled',
		'false'
	);

	// Discarding deletes exactly that record from the device.
	await offered.getByRole('button', { name: 'Discard my changes' }).click();
	const dialog = second.getByRole('dialog');
	await expect(dialog.getByTestId('discard-list')).toContainText(/img_[a-f0-9]{64}/);
	for (const size of [
		{ width: 1440, height: 900 },
		{ width: 320, height: 568 }
	]) {
		await second.setViewportSize(size);
		await expect
			.poll(() => dialog.evaluate((node) => node.clientWidth))
			.toBeLessThanOrEqual(size.width);
		await expect
			.poll(() => dialog.evaluate((node) => node.scrollWidth - node.clientWidth))
			.toBeLessThanOrEqual(1);
	}
	await dialog.getByRole('button', { name: 'Discard them' }).press('Enter');
	await expect(offered).toHaveCount(0);
	const workflow = second.getByRole('button', { name: 'Workflow panel', exact: true });
	await expect(workflow).toBeFocused();
	await expect(workflow).toBeInViewport();
	await expect.poll(() => deviceBoxes(second)).toEqual([]);
});

async function delayDraftCommits(page: Page) {
	// Hold the app's view of draft write commits, as the W02-D11 witness hooks
	// `oncomplete`: the browser commits, the app learns of it only on release.
	await page.addInitScript(() => {
		const scope = window as unknown as { holdCommits: boolean; releaseCommits: () => void };
		scope.holdCommits = false;
		// IndexedDB may finish after the test has already released the barrier.
		const released = new Promise<void>((resolve) => {
			scope.releaseCommits = () => {
				scope.holdCommits = false;
				resolve();
			};
		});
		const descriptor = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
		if (!descriptor?.set) return;
		// eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own receiver
		const set = descriptor.set;
		Object.defineProperty(IDBTransaction.prototype, 'oncomplete', {
			...descriptor,
			set(this: IDBTransaction, callback: ((event: Event) => void) | null) {
				const hold =
					scope.holdCommits &&
					this.mode === 'readwrite' &&
					this.objectStoreNames.contains('drafts');
				set.call(
					this,
					callback && hold
						? (event: Event) => void released.then(() => callback.call(this, event))
						: callback
				);
			}
		});
	});
	return {
		hold: () =>
			page.evaluate(() => ((window as unknown as { holdCommits: boolean }).holdCommits = true)),
		release: () =>
			page.evaluate(() => (window as unknown as { releaseCommits: () => void }).releaseCommits())
	};
}

test('a write queued at takeover reaches the sibling even after its first recovery scan', async ({
	page,
	context
}) => {
	const datasetId = uniqueDataset('late-device');
	const commits = await delayDraftCommits(page);
	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	await commits.hold();
	const held = await holdSaves(page);
	try {
		await nudgeBox(page);
		await expect.poll(held.committed).toBe(1);
		await expect.poll(() => deviceBoxes(page)).toEqual([25.6]);
		await nudgeBox(page);
		await expectBoxLeft(page, 420);
		expect(await wouldWarn(page)).toBe(true);
		const next = await context.newPage();
		await startLabeling(next, datasetId);
		await next.getByRole('button', { name: 'Take over' }).click();
		await expectBoxLeft(next, 410);
		await expect(next.getByRole('button', { name: 'Confirm & next' })).toHaveAttribute(
			'aria-disabled',
			'false'
		);
		await expect(stranded(next)).toHaveCount(0);
		await commits.release();
		await expect.poll(() => deviceBoxes(next)).toEqual([26.3]);
		held.release();
		await expect(page.getByRole('heading', { name: 'Open in another tab' })).toBeVisible();
		await page.close();
		await expect(stranded(next).getByTestId('stranded-values')).toHaveText(/Left 26\.3%/);
		await expectBoxLeft(next, 410);
		await next.getByTestId('app-bar').getByRole('link', { name: 'Inspect', exact: true }).click();
		await expect(next.getByRole('dialog', { name: 'Leave with unsaved changes?' })).toBeVisible();
	} finally {
		held.release();
		if (!page.isClosed()) await commits.release();
	}
});

for (const intent of ['leave', 'sign out'] as const) {
	test(`a late receipt clears the earlier edit and withdraws the ${intent} warning after takeover`, async ({
		page,
		context
	}) => {
		const datasetId = uniqueDataset('late-takeover');
		await signInAndSeed(page, datasetId);
		await startLabeling(page, datasetId);
		const held = await holdSaves(page);
		try {
			await nudgeBox(page);
			await expect.poll(held.committed).toBe(1);
			await expect.poll(() => deviceBoxes(page)).toEqual([25.6]);
			const next = await context.newPage();
			await startLabeling(next, datasetId);
			await next.getByRole('button', { name: 'Take over' }).click();
			await expectBoxLeft(next, 410);
			await expect(stranded(next)).toHaveCount(0);
			for (const position of [420, 430]) {
				const saved = next.waitForResponse('**/api/work/command');
				await nudgeBox(next);
				expect((await saved).status()).toBe(200);
				await expect(saveStatus(next)).toHaveText('Saved to server');
				await expectBoxLeft(next, position);
			}
			const inspect = next
				.getByTestId('app-bar')
				.getByRole('link', { name: 'Inspect', exact: true });
			let logouts = 0;
			next.on('request', (request) => {
				if (request.url().endsWith('/api/logout')) logouts++;
			});
			await expect(stranded(next).getByTestId('stranded-values')).toHaveText(/Left 25\.6%/);
			if (intent === 'leave') await inspect.click();
			else {
				await next.getByRole('button', { name: /^Account: / }).click();
				await next.getByRole('menuitem', { name: 'Sign out' }).click();
			}
			const question = next.getByRole('dialog', {
				name:
					intent === 'leave' ? 'Leave with unsaved changes?' : 'Sign out before your work is saved?'
			});
			await expect(question).toBeVisible();
			held.release();
			await expect.poll(() => deviceBoxes(next)).toEqual([]);
			await expect(question).toHaveCount(0);
			await expect(stranded(next)).toHaveCount(0);
			await expectBoxLeft(next, 430);
			expect(logouts).toBe(0);
			await inspect.click();
			await expect(next).toHaveURL('/datasets/' + datasetId + '/inspect');
		} finally {
			held.release();
		}
	});
}

test('offline edits stay on this device, reload without a prompt, and are offered after Take over', async ({
	page
}) => {
	const datasetId = uniqueDataset('e2e-offline');
	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	await expect(page.getByTestId('box-handles')).toBeVisible();
	const online = await loseSaves(page);
	await nudgeBox(page);
	await expect(saveStatus(page)).toHaveText('Saved on this device');
	await expect(
		page.getByRole('alert').filter({ hasText: 'Your changes are saved on this device' })
	).toBeVisible({ timeout: 10_000 });
	await online();

	let asked = 0;
	page.on('dialog', (prompt) => {
		asked += 1;
		void prompt.accept();
	});
	await page.reload();
	expect(asked).toBe(0);
	// The reloaded document is a new workspace; the old one still holds the lease.
	await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
	await page.getByRole('button', { name: 'Take over' }).click();
	// Taking over starts a new lease: the edit is offered, never applied on its own.
	await expect(page.getByTestId('box-handles')).toBeVisible();
	await expectBoxLeft(page, 400);
	await expect(stranded(page).getByTestId('stranded-values')).toHaveText(
		'Left 25.6%, Top 25.0%, Width 50.0%, Height 50.0%'
	);
	await expect(page.getByText('Restored unsaved changes')).toHaveCount(0);
	expect(await deviceBoxes(page)).toEqual([25.6]);
});

test('a late acknowledgement records the older save without replacing newer edits', async ({
	page
}) => {
	const datasetId = uniqueDataset('e2e-late');
	await signInAndSeed(page, datasetId);
	const saves: number[] = [];
	page.on('request', (request) => {
		if (!request.url().endsWith('/api/work/command')) return;
		const body = request.postDataJSON() as {
			intent: { kind: string; draft?: { geometry: { x: number } } };
		};
		if (body.intent.kind === 'saveDraft' && body.intent.draft)
			saves.push(body.intent.draft.geometry.x);
	});
	await startLabeling(page, datasetId);
	await expect(page.getByTestId('box-handles')).toBeVisible();
	const held = await holdSaves(page);
	await nudgeBox(page);
	await expect.poll(held.committed).toBe(1);
	await nudgeBox(page);
	await expect(saveStatus(page)).toHaveAttribute('data-save-state', 'device');
	await expect(saveStatus(page)).toContainText('Saving to server');
	held.release();
	await expect(saveStatus(page)).toHaveText('Saved to server');
	await expectBoxLeft(page, 420);
	expect(saves.map((x) => Math.round(x * 1600))).toEqual([410, 420]);
});

test('leaving waits for the save in flight, then continues and leaves the work', async ({
	page
}) => {
	const datasetId = uniqueDataset('e2e-pending');
	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	await expect(page.getByTestId('box-handles')).toBeVisible();
	const order: string[] = [];
	page.on('requestfinished', (request) => {
		const path = new URL(request.url()).pathname;
		if (path === '/api/work/command' || path === '/api/work/leave') order.push(path);
	});
	const held = await holdSaves(page);
	await nudgeBox(page);
	await expect.poll(held.committed).toBe(1);
	await page.getByRole('link', { name: 'Labello' }).click();
	await expect(page.getByTestId('leaving-status')).toBeVisible();
	await expect(page).toHaveURL(/\/annotate\?/);
	held.release();
	await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
	await expect.poll(() => order).toEqual(['/api/work/command', '/api/work/leave']);

	// The departure released the lease: a fresh visit gets it writable at once.
	await startLabeling(page, datasetId);
	await expectBoxLeft(page, 410);
	await expect(page.getByRole('heading', { name: 'Open in another tab' })).toHaveCount(0);
});

/** Fail the first device draft read, as package 02's W02-D12 witness does. */
async function failFirstDraftRead(page: Page) {
	await page.addInitScript(() => {
		// eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own receiver
		const get = IDBObjectStore.prototype.get;
		// eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own receiver
		const put = IDBObjectStore.prototype.put;
		const probe = { reads: 0, committed: [] as number[] };
		(window as unknown as { draftProbe: typeof probe }).draftProbe = probe;
		IDBObjectStore.prototype.get = function (this: IDBObjectStore, key) {
			if (this.name === 'drafts' && typeof key === 'string' && key.startsWith('draft/')) {
				probe.reads += 1;
				if (probe.reads === 1) throw new DOMException('fixture read failure', 'UnknownError');
			}
			return get.call(this, key);
		};
		IDBObjectStore.prototype.put = function (this: IDBObjectStore, value, key) {
			const x = (value as { payload?: { geometry?: { x?: number } } }).payload?.geometry?.x;
			if (this.name === 'drafts') {
				this.transaction.addEventListener('complete', () => {
					if (typeof x === 'number') probe.committed.push(x);
				});
			}
			return put.call(this, value, key);
		};
	});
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

test('d12: a failed draft read asks first, and Retry restores protection for the next edit', async ({
	page
}) => {
	const datasetId = uniqueDataset('e2e-d12');
	const probe = await failFirstDraftRead(page);
	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	const dialog = page.getByRole('dialog', { name: 'Cannot protect this draft' });
	await expect(dialog).toBeVisible();
	await expect(page.getByTestId('viewport')).toHaveAccessibleDescription(/View only/);
	await dialog.getByRole('button', { name: 'Retry' }).click();
	await expect.poll(probe.reads).toBeGreaterThanOrEqual(2);
	await nudgeBox(page);
	await expect(saveStatus(page)).toHaveText(/Saved on this device|Saved to server/);
	await expect.poll(probe.committed).toContain(410 / 1600);
});

test('continuing without local protection is explicit, and closing with unsaved input asks first', async ({
	page
}) => {
	const datasetId = uniqueDataset('e2e-unprotected');
	const probe = await failFirstDraftRead(page);
	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	const dialog = page.getByRole('dialog', { name: 'Cannot protect this draft' });
	await dialog.getByRole('button', { name: 'Continue without local protection' }).click();
	await loseSaves(page);
	await nudgeBox(page);
	await expect(saveStatus(page)).toHaveText('Not saved on this device');
	expect(await probe.committed()).toEqual([]);

	let asked = 0;
	page.on('dialog', (prompt) => {
		if (prompt.type() === 'beforeunload') asked += 1;
		void prompt.dismiss();
	});
	await page.close({ runBeforeUnload: true });
	await expect.poll(() => asked).toBe(1);
});

test('the unload barrier follows actual commits: warn before the device commit, not after (CST-10/20)', async ({
	page
}) => {
	const datasetId = uniqueDataset('e2e-barrier');
	const commits = await delayDraftCommits(page);
	/** Whether leaving now would ask, via the same beforeunload path the browser uses. */
	const wouldWarn = () =>
		page.evaluate(() => {
			const event = new Event('beforeunload', { cancelable: true });
			window.dispatchEvent(event);
			return event.defaultPrevented;
		});

	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	await expect(page.getByTestId('box-handles')).toBeVisible();
	expect(await wouldWarn()).toBe(false);
	const ack = await holdSaves(page);
	await commits.hold();
	await nudgeBox(page);
	await expect(saveStatus(page)).toHaveText('Saving on this device');
	expect(await wouldWarn()).toBe(true);

	await commits.release();
	await expect(saveStatus(page)).toHaveAttribute('data-save-state', 'device');
	await expect(saveStatus(page)).toContainText('Saved on this device');
	await expect(saveStatus(page)).not.toContainText('Saved to server');
	await expect.poll(ack.committed).toBe(1);
	expect(await wouldWarn()).toBe(false);

	ack.release();
	await expect(saveStatus(page)).toHaveText('Saved to server');
	expect(await wouldWarn()).toBe(false);
});

// --- Review regressions: no edit is lost or silently overwritten -------------

/** This document has no BroadcastChannel: it learns of a takeover only from the device or the server. */
async function suppressBroadcast(page: Page) {
	await page.addInitScript(() => {
		Reflect.deleteProperty(window, 'BroadcastChannel');
	});
}

/** The box `x` of every draft record on this device, whatever its key. */
function deviceBoxes(page: Page): Promise<number[]> {
	return page.evaluate(
		() =>
			new Promise<number[]>((resolve, reject) => {
				const open = indexedDB.open('labello-drafts');
				open.onerror = () => reject(new Error('could not open the draft database'));
				open.onsuccess = () => {
					const db = open.result;
					if (!db.objectStoreNames.contains('drafts')) {
						db.close();
						resolve([]);
						return;
					}
					const request = db.transaction('drafts').objectStore('drafts').getAll();
					request.onsuccess = () => {
						db.close();
						resolve(
							(request.result as { payload?: { geometry?: { x?: number } } }[])
								.map((value) => value.payload?.geometry?.x)
								.filter((x): x is number => typeof x === 'number')
								.map((x) => Math.round(x * 1000) / 10)
						);
					};
				};
			})
	);
}

/** Whether closing the page now would ask, via the beforeunload path the browser uses. */
function wouldWarn(page: Page) {
	return page.evaluate(() => {
		const event = new Event('beforeunload', { cancelable: true });
		window.dispatchEvent(event);
		return event.defaultPrevented;
	});
}

const stranded = (page: Page) => page.getByTestId('stranded-changes');

test('a lost confirmation reply locks the box; Retry replays it and deletes only the record it covers', async ({
	page
}) => {
	const datasetId = uniqueDataset('e2e-lost-confirm');
	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	await expect(page.getByTestId('box-handles')).toBeVisible();
	let dropped = 0;
	await page.route('**/api/work/command', async (route) => {
		if (commandKind(route) !== 'confirm' || dropped > 0) return route.continue();
		// The server commits the confirmation; its reply never arrives.
		await route.fetch();
		dropped += 1;
		await route.abort('internetdisconnected');
	});
	await nudgeBox(page);
	await expect(saveStatus(page)).toHaveText(/Saved on this device|Saved to server/);
	await page.getByRole('button', { name: 'Confirm & next' }).click();
	const unknown = page.getByRole('alert').filter({ hasText: 'it may already be recorded' });
	await expect(unknown).toBeVisible();
	// The outcome may already be final: no new edit is accepted meanwhile.
	await expect(page.getByTestId('viewport')).toHaveAccessibleDescription(/View only/);
	await expectBoxLeft(page, 410);
	await unknown.getByRole('button', { name: 'Retry' }).click();
	await expect(page.getByRole('heading', { name: 'No objects need confirming' })).toBeVisible();
	await expect.poll(() => deviceBoxes(page)).toEqual([]);
});

test('leaving while commands fail asks first, and a released assignment’s record is offered, never applied', async ({
	page
}) => {
	const datasetId = uniqueDataset('e2e-leave-device');
	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	await expect(page.getByTestId('box-handles')).toBeVisible();
	await page.route('**/api/work/command', (route) => route.abort('internetdisconnected'));
	await nudgeBox(page);
	await expect(saveStatus(page)).toHaveText('Saved on this device');
	await page.getByRole('link', { name: 'Labello' }).click();
	const ask = page.getByRole('dialog', { name: 'Leave with unsaved changes?' });
	await expect(ask).toBeVisible({ timeout: 15_000 });
	await expect(ask).toContainText('haven’t reached the server');
	const departure = page.waitForResponse((response) => response.url().endsWith('/api/work/leave'));
	await ask.getByRole('button', { name: 'Leave anyway' }).click();
	await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
	expect((await departure).ok()).toBe(true);
	expect(await deviceBoxes(page)).toEqual([25.6]);
	await page.unroute('**/api/work/command');

	// The server hands the object out under a new assignment: it opens at the
	// server's value, and the released assignment's record is offered for recovery.
	await startLabeling(page, datasetId);
	await expect(page.getByTestId('box-handles')).toBeVisible();
	await expectBoxLeft(page, 400);
	await expect(page.getByRole('dialog', { name: 'Keep your unsaved changes?' })).toHaveCount(0);
	await expect(page.getByText('Restored unsaved changes')).toHaveCount(0);
	await expect(stranded(page).getByTestId('stranded-values')).toHaveText(
		'Left 25.6%, Top 25.0%, Width 50.0%, Height 50.0%'
	);
});

test('a tab that missed the takeover (no BroadcastChannel) writes only its own lease, which is offered, not applied', async ({
	page,
	context
}) => {
	const datasetId = uniqueDataset('e2e-fence');
	await suppressBroadcast(page);
	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	await expect(page.getByTestId('box-handles')).toBeVisible();
	expect(await deviceBoxes(page)).toEqual([]);

	const second = await context.newPage();
	await suppressBroadcast(second);
	await startLabeling(second, datasetId);
	await second.getByRole('button', { name: 'Take over' }).click();
	await expect(second.getByTestId('box-handles')).toBeVisible();
	// The first tab heard nothing and still shows its editor.
	await expect(page.getByTestId('box-handles')).toBeVisible();

	// Its edit lands under its own, now stale, lease; the server refuses its save.
	await nudgeBox(page);
	await expect(page.getByRole('heading', { name: 'Open in another tab' })).toBeVisible();
	expect(await deviceBoxes(page)).toEqual([25.6]);
	await expectBoxLeft(second, 400);

	const third = await context.newPage();
	await suppressBroadcast(third);
	await startLabeling(third, datasetId);
	await third.getByRole('button', { name: 'Take over' }).click();
	await expect(third.getByTestId('box-handles')).toBeVisible();
	await expectBoxLeft(third, 400);
	await expect(third.getByText('Restored unsaved changes')).toHaveCount(0);
	await expect(stranded(third).getByTestId('stranded-values')).toHaveText(
		'Left 25.6%, Top 25.0%, Width 50.0%, Height 50.0%'
	);
});

test('a takeover never silently drops input saved nowhere (QuotaExceededError, saves blocked)', async ({
	page,
	context
}) => {
	const datasetId = uniqueDataset('e2e-quota-takeover');
	await failDraftWrites(page);
	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	await expect(page.getByTestId('box-handles')).toBeVisible();
	await loseSaves(page);
	await nudgeBox(page);
	await expect(saveStatus(page)).toHaveText('Couldn’t save on this device');

	const second = await context.newPage();
	await startLabeling(second, datasetId);
	await second.getByRole('button', { name: 'Take over' }).click();
	await expect(second.getByTestId('box-handles')).toBeVisible();
	await expectBoxLeft(second, 400);

	await expect(page.getByRole('heading', { name: 'Open in another tab' })).toBeVisible();
	const kept = stranded(page);
	await expect(kept).toBeVisible();
	await expect(kept.getByTestId('stranded-values')).toHaveText(
		'Left 25.6%, Top 25.0%, Width 50.0%, Height 50.0%'
	);
	expect(await wouldWarn(page)).toBe(true);
	await kept.getByRole('button', { name: 'Discard my changes' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Discard them' }).click();
	await expect(kept).toHaveCount(0);
	expect(await wouldWarn(page)).toBe(false);
});

test('taking over a legacy claim uses the replacement assignment and generation the server returns', async ({
	page
}) => {
	const datasetId = takeoverDataset;
	await signIn(page);
	const legacy = process.env.LABELLO_E2E_LEGACY_CLAIM;
	expect(legacy).toBeTruthy();

	const displays: { status: number; assignmentId: string; generation: string }[] = [];
	page.on('response', (response) => {
		if (!response.url().endsWith('/api/work/display')) return;
		const body = response.request().postDataJSON() as {
			generation: string;
			item: { assignmentId: string };
		};
		displays.push({
			status: response.status(),
			assignmentId: body.item.assignmentId,
			generation: body.generation
		});
	});
	const takenOver = page.waitForResponse((response) =>
		response.url().endsWith('/api/work/takeover')
	);
	await page.goto(`/datasets/${datasetId}/annotate?workflow=robot-boxes`);
	await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
	await page.getByRole('button', { name: 'Take over' }).click();
	const replacement = (await (await takenOver).json()) as {
		assignmentId: string;
		generation: string;
	};
	expect(replacement.assignmentId).not.toBe(legacy);
	await expect(page.getByTestId('box-handles')).toBeVisible();
	expect(displays).toEqual([
		{ status: 200, assignmentId: replacement.assignmentId, generation: replacement.generation }
	]);
	await nudgeBox(page);
	await expect(saveStatus(page)).toHaveText('Saved to server');
});

async function editWithoutSaving(page: Page) {
	await loseSaves(page);
	const offline = page.waitForEvent('requestfailed', (request) =>
		request.url().endsWith('/api/work/command')
	);
	await nudgeBox(page);
	await expect(saveStatus(page)).toHaveText('Couldn’t save on this device');
	await offline;
	expect(await wouldWarn(page)).toBe(true);
}

function setRoles(sibling: Page, datasetId: string, roles: string[]) {
	return ok(sibling, 'PUT', `/datasets/${datasetId}/roles`, { json: { userId: 'admin', roles } });
}

async function revokeAndRestore(page: Page, sibling: Page, datasetId: string) {
	let writes = 0;
	page.on('request', (request) => {
		if (/\/api\/work\/(command|leave)$/.test(request.url())) writes += 1;
	});
	await setRoles(sibling, datasetId, ['reviewer', 'data_admin']);
	await expect(page.getByRole('heading', { name: /Annotate isn’t open to you/ })).toBeVisible();
	await expect(page.getByTestId('box-handles')).toHaveCount(0);
	await expect(stranded(page)).toHaveCount(0);
	expect(await wouldWarn(page)).toBe(true);

	await setRoles(sibling, datasetId, ['annotator', 'reviewer', 'data_admin']);
	await expect(
		page.getByRole('main').getByRole('button', { name: 'Start labeling' })
	).toBeVisible();
	await expect(stranded(page).getByTestId('stranded-values')).toHaveText(
		'Left 25.6%, Top 25.0%, Width 50.0%, Height 50.0%'
	);
	expect(await wouldWarn(page)).toBe(true);
	expect(writes).toBe(0);
}

test('revoking access during a volatile edit suspends work without saving or leaving', async ({
	page,
	context
}) => {
	const datasetId = uniqueDataset('e2e-revoked');
	await failDraftWrites(page);
	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	await expect(page.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();
	const sibling = await context.newPage();
	await sibling.goto('/datasets');
	await editWithoutSaving(page);
	await page.setViewportSize({ width: 320, height: 320 });
	await revokeAndRestore(page, sibling, datasetId);
	await stranded(page).getByRole('button', { name: 'Copy my changes' }).focus();
	await page.keyboard.press('Tab');
	const discard = stranded(page).getByRole('button', { name: 'Discard my changes' });
	await expect(discard).toBeFocused();
	await expect(discard).toBeInViewport();
});

test('a late save receipt clears its device revision after access is restored', async ({
	page,
	context
}) => {
	const datasetId = uniqueDataset('late-receipt');
	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	await expect(page.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();
	const sibling = await context.newPage();
	await sibling.goto('/datasets');
	const held = await holdSaves(page);
	await nudgeBox(page);
	await expect.poll(held.committed).toBe(1);
	await expect.poll(() => deviceBoxes(page)).toEqual([25.6]);

	await setRoles(sibling, datasetId, ['reviewer', 'data_admin']);
	await expect(page.getByRole('heading', { name: /Annotate isn’t open to you/ })).toBeVisible();
	await setRoles(sibling, datasetId, ['annotator', 'reviewer', 'data_admin']);
	const start = page.getByRole('main').getByRole('button', { name: 'Start labeling' });
	await expect(start).toBeVisible();
	held.release();
	await expect.poll(() => deviceBoxes(page)).toEqual([]);
	await start.click();
	await page.getByRole('button', { name: 'Take over' }).click();
	await expectBoxLeft(page, 410);
	await expect(stranded(page)).toHaveCount(0);
});

test('availability outages allow edits but a current role denial suspends the editor', async ({
	page,
	context
}) => {
	const datasetId = uniqueDataset('availability-denial');
	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	await expect(page.getByTestId('box-handles')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();
	const sibling = await context.newPage();
	await sibling.goto('/datasets');
	await page.bringToFront();
	await page.route('**/api/datasets', (route) => route.abort('internetdisconnected'));
	const availability = '**/work-availability?kind=annotation';
	await page.route(availability, (route) => route.fulfill({ status: 503, json: {} }));
	const read = (status: number) =>
		page.waitForResponse(
			(response) =>
				response.url().endsWith('/work-availability?kind=annotation') &&
				response.status() === status
		);
	const unavailable = read(503);
	await setRoles(sibling, datasetId, ['annotator', 'data_admin']);
	await unavailable;
	await nudgeBox(page);
	await expect(saveStatus(page)).toHaveText('Saved to server');

	await page.unroute(availability);
	const denied = read(403);
	await setRoles(sibling, datasetId, ['reviewer', 'data_admin']);
	await denied;
	const retry = page.getByRole('main').getByRole('button', { name: 'Retry' });
	await expect(retry).toBeVisible();
	await expect(page.getByTestId('box-handles')).toHaveCount(0);
	await page.unroute('**/api/datasets');
	await retry.click();
	await expect(page.getByRole('heading', { name: /Annotate isn’t open to you/ })).toBeVisible();
	await setRoles(sibling, datasetId, ['annotator', 'reviewer', 'data_admin']);
	await expect(
		page.getByRole('main').getByRole('button', { name: 'Start labeling' })
	).toBeVisible();
});

test('a membership denial protects work while both the catalog and availability are offline', async ({
	page,
	context
}) => {
	const datasetId = uniqueDataset('membership-denial');
	await failDraftWrites(page);
	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	await expect(page.getByTestId('box-handles')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();
	const sibling = await context.newPage();
	await sibling.goto('/datasets');
	await page.bringToFront();
	await editWithoutSaving(page);

	const offline = (route: Route) => route.fulfill({ status: 503, json: {} });
	await page.route('**/api/datasets', offline);
	await page.route('**/work-availability?kind=annotation', offline);
	// A member read can report loss of access before either role read recovers.
	const progress = '**/api/datasets/' + datasetId + '/progress';
	await page.route(progress, (route) => route.fulfill({ status: 401, json: {} }));
	const denied = page.waitForResponse(progress);
	await setRoles(sibling, datasetId, ['reviewer', 'data_admin']);
	expect((await denied).status()).toBe(401);
	await expect(page.getByRole('main').getByRole('button', { name: 'Retry' })).toBeVisible();
	await expect(page.getByTestId('box-handles')).toHaveCount(0);
	await expect(stranded(page)).toHaveCount(0);
	expect(await wouldWarn(page)).toBe(true);
	await page.unrouteAll({ behavior: 'wait' });
	await setRoles(sibling, datasetId, ['annotator', 'reviewer', 'data_admin']);
	await expect(stranded(page).getByTestId('stranded-values')).toHaveCount(1);
	expect(await wouldWarn(page)).toBe(true);
});

test('a denied save suspends work through a dataset list outage until a fresh grant', async ({
	page,
	context
}) => {
	const datasetId = uniqueDataset('e2e-denied');
	// Isolate the command denial even if the availability refresh wins the race.
	await page.route('**/work-availability?kind=annotation', (route) =>
		route.fulfill({ status: 503, json: {} })
	);
	await failDraftWrites(page);
	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	await expect(page.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();
	const sibling = await context.newPage();
	await sibling.goto('/datasets');

	// Hold an authorized list from before the denial. Only subsequent list reads fail.
	let release!: () => void;
	const held = new Promise<void>((done) => (release = done));
	let captured = false;
	await page.route('**/api/datasets', (route) => route.abort('internetdisconnected'));
	await page.route(
		'**/api/datasets',
		async (route) => {
			const response = await route.fetch();
			captured = response.ok();
			await held;
			await route.fulfill({ response });
		},
		{ times: 1 }
	);
	await setRoles(sibling, datasetId, ['annotator', 'data_admin']);
	await expect.poll(() => captured).toBe(true);

	let commands = 0;
	page.on('request', (request) => {
		if (/\/api\/work\/(command|leave)$/.test(request.url())) commands += 1;
	});
	await page.route(
		'**/api/work/command',
		async (route) => {
			await setRoles(sibling, datasetId, ['reviewer', 'data_admin']);
			await route.continue();
		},
		{ times: 1 }
	);
	const denied = page.waitForResponse('**/api/work/command');
	await nudgeBox(page);
	expect((await denied).status()).toBe(403);
	const retry = page.getByRole('main').getByRole('button', { name: 'Retry' });
	await expect(retry).toBeVisible();
	release();
	const offline = page.waitForEvent('requestfailed', (request) =>
		request.url().endsWith('/api/datasets')
	);
	await retry.press('Enter');
	await offline;
	await expect(retry).toBeVisible();
	await expect(page.getByTestId('box-handles')).toHaveCount(0);
	await expect(stranded(page)).toHaveCount(0);
	expect(await wouldWarn(page)).toBe(true);

	await page.unroute('**/api/datasets');
	await retry.click();
	await expect(page.getByRole('heading', { name: /Annotate isn’t open to you/ })).toBeVisible();
	await expect(stranded(page)).toHaveCount(0);
	await setRoles(sibling, datasetId, ['annotator', 'reviewer', 'data_admin']);
	await expect(stranded(page).getByTestId('stranded-values')).toHaveCount(1);
	await expect(page.getByTestId('box-handles')).toHaveCount(0);
	expect(await wouldWarn(page)).toBe(true);
	expect(commands).toBe(1);
});

test('a failed sibling sign-out hides a volatile edit and restores recovery only after the session check', async ({
	page,
	context
}) => {
	const datasetId = uniqueDataset('e2e-interrupted');
	await failDraftWrites(page);
	await signInAndSeed(page, datasetId);
	await startLabeling(page, datasetId);
	await expect(page.getByTestId('box-handles')).toBeVisible();
	const sibling = await context.newPage();
	await sibling.goto('/datasets');
	await sibling.route('**/api/logout', (route) => route.abort('internetdisconnected'));
	await sibling.getByRole('button', { name: /^Account: / }).click();
	await editWithoutSaving(page);

	let release!: () => void;
	const held = new Promise<void>((done) => (release = done));
	await page.route('**/api/me', async (route) => {
		await held;
		await route.continue();
	});
	await sibling.getByRole('menuitem', { name: 'Sign out' }).click();
	await expect(page.getByTestId('session-check')).toBeVisible();
	await expect(page.getByRole('button', { name: /^Account: / })).toHaveCount(0);
	await expect(page.getByTestId('box-handles')).toHaveCount(0);
	await expect(stranded(page)).toHaveCount(0);
	expect(await wouldWarn(page)).toBe(true);
	release();

	const values = stranded(page).getByTestId('stranded-values');
	await expect(values).toHaveText('Left 25.6%, Top 25.0%, Width 50.0%, Height 50.0%');
	// This time the catalog is unreachable. The role-specific read alone must
	// hide both the recovery and its open question, even before a new visit.
	await page.bringToFront();
	await expect(page.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();
	await stranded(page).getByRole('button', { name: 'Discard my changes' }).click();
	await expect(page.getByTestId('discard-list')).toBeVisible();
	await page.route('**/api/datasets', (route) => route.abort('internetdisconnected'));
	const denied = page.waitForResponse(
		(r) => r.status() === 403 && r.url().endsWith('/work-availability?kind=annotation')
	);
	await setRoles(sibling, datasetId, ['reviewer', 'data_admin']);
	await denied;
	const retry = page.getByRole('main').getByRole('button', { name: 'Retry' });
	await expect(retry).toBeVisible();
	await expect(stranded(page)).toHaveCount(0);
	await expect(page.getByTestId('discard-list')).toHaveCount(0);
	expect(await wouldWarn(page)).toBe(true);
	await page.unroute('**/api/datasets');
	await retry.click();
	await expect(page.getByRole('heading', { name: /Annotate isn’t open to you/ })).toBeVisible();
	await setRoles(sibling, datasetId, ['annotator', 'reviewer', 'data_admin']);
	await expect(values).toHaveCount(1);
	await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
	await page.getByRole('button', { name: 'Take over' }).click();
	await expectBoxLeft(page, 400);
	await expect(values).toHaveCount(1);
	expect(await wouldWarn(page)).toBe(true);
	await stranded(page).getByRole('button', { name: 'Discard my changes' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Discard them' }).click();
	await expect(stranded(page)).toHaveCount(0);
	expect(await wouldWarn(page)).toBe(false);
});

for (const state of ['unsaved', 'stalled'] as const) {
	test(`signing out elsewhere dismisses an open ${state} work question`, async ({
		page,
		context
	}) => {
		const datasetId = uniqueDataset('e2e-sign-out');
		if (state === 'stalled') await page.clock.install();
		await failDraftWrites(page);
		await signInAndSeed(page, datasetId);
		await startLabeling(page, datasetId);
		const sibling = await context.newPage();
		await sibling.goto('/datasets');
		const held = state === 'stalled' ? await holdSaves(page) : undefined;
		if (!held) await loseSaves(page);
		await nudgeBox(page);
		await expect(saveStatus(page)).toHaveText('Couldn’t save on this device');
		const signOut = async (tab: Page) => {
			await tab.getByRole('button', { name: /^Account: / }).click();
			await tab.getByRole('menuitem', { name: 'Sign out' }).click();
		};
		let logouts = 0;
		page.on('request', (request) => {
			if (request.url().endsWith('/api/logout')) logouts += 1;
		});
		await signOut(page);
		if (held) {
			await expect.poll(held.committed).toBe(1);
			await page.clock.fastForward(16_000);
		}
		const question = page.getByRole('dialog', { name: 'Sign out before your work is saved?' });
		await expect(question).toBeVisible();
		await signOut(sibling);
		await expect(sibling).toHaveURL(/\/login$/);
		await expect(page).toHaveURL(/\/login\?next=/);
		await expect(question).toHaveCount(0);
		await expect(page.getByText(/Unsaved changes may be lost/)).toBeVisible();
		if (held) {
			// A new session of the same account takes over before the old save answers.
			await signIn(sibling);
			await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
			await page.getByRole('button', { name: 'Take over' }).click();
			await expect(page.getByTestId('box-handles')).toBeVisible();
			let leaves = 0;
			page.on('request', (request) => {
				if (request.url().endsWith('/api/work/leave')) leaves += 1;
			});
			const reply = page.waitForResponse('**/api/work/command');
			held.release();
			await reply;
			await page.clock.fastForward(16_000);
			await expect(question).toHaveCount(0);
			await nudgeBox(page);
			await expect(saveStatus(page)).toHaveText('Saved to server');
			expect(leaves).toBe(0);
		}
		expect(await wouldWarn(page)).toBe(false);
		expect(logouts).toBe(0);
	});
}

for (const stage of ['leave', 'logout', 'discard', 'navigate', 'recovery', 'revocation'] as const) {
	test(`sign-out prevents new edits during ${stage} and restores work on failure`, async ({
		page
	}) => {
		const id = uniqueDataset('sign-out-boundary');
		await failDraftWrites(page);
		await signInAndSeed(page, id);
		await startLabeling(page, id);
		const main = page.getByRole('main');
		const editor = page.getByTestId('box-handles');
		await expect(editor).toBeVisible();
		const discard = stage !== 'leave' && stage !== 'logout';
		const navigate = stage === 'navigate' || stage === 'recovery' || stage === 'revocation';
		if (discard) {
			await editWithoutSaving(page);
			await expect(main.getByRole('alert').filter({ hasText: /reach the server/ })).toContainText(
				'Keep this page open'
			);
			expect(await deviceBoxes(page)).toEqual([]);
			if (stage === 'recovery') {
				await page.evaluate(() => {
					const sibling = new BroadcastChannel('labello.session');
					sibling.postMessage({ type: 'sessionChanged' });
					sibling.close();
				});
				await expect(stranded(page)).toBeVisible();
			}
		}

		let release!: () => void;
		const held = new Promise<void>((done) => (release = done));
		let waiting = false;
		if (stage === 'leave') {
			await page.route(
				'**/api/work/leave',
				async (route) => {
					const response = await route.fetch();
					expect(response.ok()).toBe(true);
					waiting = true;
					await held;
					await route.fulfill({ response });
				},
				{ times: 1 }
			);
		}
		await page.route('**/api/logout', async (route) => {
			if (stage !== 'leave') {
				waiting = true;
				await held;
			}
			await route.abort('internetdisconnected');
		});
		await page.getByRole('button', { name: /^Account: / }).click();
		await page.getByRole('menuitem', { name: 'Sign out' }).click();
		if (discard) {
			await page.getByRole('button', { name: 'Sign out anyway' }).click();
		}
		try {
			await expect.poll(() => waiting).toBe(true);
			await expect(main.getByText('Signing out', { exact: true })).toBeVisible();
			await expect(main.getByRole('button', { name: 'Start labeling' })).toHaveCount(0);
			await expect(editor).toHaveCount(0);
			expect(await wouldWarn(page)).toBe(discard);
			if (navigate) {
				await page
					.getByTestId('app-bar')
					.getByRole('link', { name: 'Inspect', exact: true })
					.click();
				await expect(page).toHaveURL('/datasets/' + id + '/inspect');
				expect(await wouldWarn(page)).toBe(true);
			}
		} finally {
			release();
		}
		if (navigate) {
			await expect(page.getByTestId('live-assertive')).toContainText('Couldn’t sign out');
		}
		if (stage === 'revocation') {
			// Returning from Inspect mounts a new availability query. Its first
			// denial must protect recovery even if the cached catalog grants access.
			await expect(page.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();
			await expect(page.getByRole('link', { name: 'Annotate', exact: true })).toBeVisible();
			const sibling = await page.context().newPage();
			await sibling.goto('/datasets');
			await page.bringToFront();
			await page.route('**/api/datasets', (route) => route.abort('internetdisconnected'));
			const offline = page.waitForEvent('requestfailed', (r) => r.url().endsWith('/api/datasets'));
			await setRoles(sibling, id, ['reviewer', 'data_admin']);
			await offline;
			const denied = page.waitForResponse(
				(r) => r.status() === 403 && r.url().endsWith('/work-availability?kind=annotation')
			);
			await page.goBack();
			await denied;
			const retry = main.getByRole('button', { name: 'Retry' });
			await expect(retry).toBeVisible();
			await expect(stranded(page)).toHaveCount(0);
			expect(await wouldWarn(page)).toBe(true);
			await page.unroute('**/api/datasets');
			await retry.click();
			await expect(main.getByRole('heading', { name: /Annotate isn’t open to you/ })).toBeVisible();
			await setRoles(sibling, id, ['annotator', 'reviewer', 'data_admin']);
		} else if (navigate) {
			await page.goBack();
		}
		await expect(main.getByRole('button', { name: 'Start labeling' })).toBeVisible();
		await expect(main.getByText('Signing out', { exact: true })).toHaveCount(0);
		if (discard) {
			await expect(stranded(page).getByTestId('stranded-values')).toHaveCount(1);
			expect(await deviceBoxes(page)).toEqual([]);
			expect(await wouldWarn(page)).toBe(true);
		} else {
			await main.getByRole('button', { name: 'Start labeling' }).click();
			await expect(editor).toBeVisible();
		}
	});
}
