import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { seedDataset } from './data-seed';
import { expect, test, type Request } from '@playwright/test';
import { upgradedDataset } from './upgraded';
import {
	ok,
	openWorkflow,
	openWorkflowForm,
	send,
	signIn,
	signInAndSeed,
	uniqueDataset
} from './seed';

const intent = (request: Request) =>
	(request.postDataJSON() as { intent: { kind: string } }).intent.kind;

test('an import started before server shutdown publishes from its staged source after restart', async ({
	page
}) => {
	await signIn(page);
	const id = process.env.LABELLO_E2E_RESTART_IMPORT;
	expect(id).toBeTruthy();
	await page.goto(`/imports/${id}`);
	const panel = page.getByTestId('import-panel');
	await panel.getByRole('textbox', { name: 'ID' }).fill('recovered-training');
	await panel
		.getByRole('textbox', { name: 'Where the labels come from' })
		.fill('Generated YOLO labels');
	await panel.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
	await expect(panel.getByTestId('check-state')).toHaveText('Checked against the uploaded files.');
	await page.getByRole('button', { name: 'Import dataset' }).click();
	await expect(page).toHaveURL(/\/datasets\/recovered-training\//);
});

test('two admin tabs race one revision alongside a confirmation and an Inspect read', async ({
	page,
	context
}) => {
	const datasetId = uniqueDataset('admin-cas');
	await signInAndSeed(page, datasetId);
	const path = `/datasets/${datasetId}/configuration`;
	const other = await context.newPage();
	await other.goto('/datasets');
	const tabs = [page, other];
	const forms = await Promise.all(
		tabs.map((tab) => ok(tab, 'GET', path) as Promise<Record<string, unknown>>)
	);
	expect(forms[0]!.expectedRevision).toEqual(forms[1]!.expectedRevision);
	const names = ['First writer', 'Second writer'];
	const worker = await context.newPage();
	await openWorkflowForm(worker, datasetId);
	await openWorkflow(worker);
	// Start the competing saves after the worker has sent its decision.
	let release!: () => void;
	const barrier = new Promise<void>((resolve) => (release = resolve));
	await worker.route('**/api/work/command', async (route) => {
		if (intent(route.request()) === 'confirm') await barrier;
		await route.continue();
	});
	const sent = worker.waitForRequest(
		(request) => request.url().endsWith('/api/work/command') && intent(request) === 'confirm'
	);
	const confirmed = worker.waitForResponse(
		(response) =>
			response.url().endsWith('/api/work/command') &&
			intent(response.request()) === 'confirm' &&
			response.ok()
	);
	await worker.getByRole('button', { name: 'Confirm & next' }).click();
	await sent;
	const writes = tabs.map((tab, index) =>
		send(tab, 'PUT', path, { json: { ...forms[index], name: names[index] } })
	);
	const inspect = send(other, 'GET', `/datasets/${datasetId}/inspect`);
	release();
	const [results, listing, decision] = await Promise.all([Promise.all(writes), inspect, confirmed]);
	expect(listing.status).toBe(200);
	expect(await decision.json()).toMatchObject({ outcome: 'confirmed' });
	const statuses = results.map((response) => response.status);
	expect([...statuses].sort()).toEqual([200, 409]);
	const winner = results[statuses.indexOf(200)]!;
	expect(await ok(page, 'GET', path)).toEqual(winner.body);
	expect(winner.body).toMatchObject({ name: names[statuses.indexOf(200)] });
});

test('the outstanding v3 review is completed through the current Overview', async ({ page }) => {
	await signIn(page);
	await page.goto(`/datasets/${upgradedDataset}/review`);
	await openWorkflow(page, 'Historical review', 'Overview');
	const approve = page.getByRole('button', { name: /Approve/ });
	await expect(approve).toHaveAttribute('aria-disabled', 'false');
	const recorded = page.waitForResponse(
		(response) =>
			response.url().endsWith('/api/work/command') &&
			intent(response.request()) === 'approveUnchanged'
	);
	await approve.click();
	expect(await (await recorded).json()).toMatchObject({ outcome: 'reviewed' });
	await expect(page.getByTestId('work-item')).toHaveCount(0);
	const previous = page.getByRole('button', { name: 'Previous', exact: true });
	await expect(previous).toHaveAttribute('aria-disabled', 'false');
	await page.screenshot({ path: test.info().outputPath('empty-review.png') });
	// The receipt is durable even if the response is lost. No decision is sent by reopening.
	const operations: string[] = [];
	await page.route('**/api/work/review-previous', async (route) => {
		operations.push((route.request().postDataJSON() as { operationId: string }).operationId);
		if (operations.length === 1) {
			expect((await route.fetch()).ok()).toBe(true);
			await route.abort('failed');
		} else if (operations.length === 2) {
			await route.fulfill({
				status: 503,
				json: { code: 'busy', message: 'Busy', requestId: 'retry-probe', fieldErrors: [] }
			});
		} else await route.continue();
	});
	await previous.click();
	const redisplayed = page.waitForResponse(
		(response) => response.url().endsWith('/api/work/display') && response.ok()
	);
	const busy = page.waitForResponse(
		(response) => response.url().endsWith('/api/work/review-previous') && response.status() === 503
	);
	await page.getByRole('button', { name: 'Retry Previous' }).click();
	await busy;
	await expect(page.getByRole('button', { name: 'Retry Previous' })).toBeVisible();
	await page.getByRole('button', { name: 'Retry Previous' }).click();
	expect(await (await redisplayed).json()).toMatchObject({
		editor: { review: { effectiveDecision: 'approved' } }
	});
	await expect(approve).toHaveAttribute('aria-disabled', 'false');
	expect(operations).toHaveLength(3);
	expect(operations[1]).toBe(operations[0]);
	expect(operations[2]).toBe(operations[0]);
	await expect(page.getByTestId('work-item')).toBeVisible();
});

test('a build change waits for a real confirmation receipt before reloading', async ({ page }) => {
	const datasetId = uniqueDataset('build-change');
	await signInAndSeed(page, datasetId);
	let announceBuild!: () => void;
	const announced = new Promise<void>((resolve) => {
		announceBuild = resolve;
	});
	let deliverReceipt!: () => void;
	const released = new Promise<void>((resolve) => {
		deliverReceipt = resolve;
	});
	await page.route('**/api/build-information', async (route) => {
		await announced;
		await route.fulfill({ json: { releaseTag: 'journey-next', sourceCommit: null } });
	});
	await page.route('**/api/work/command', async (route) => {
		if (intent(route.request()) !== 'confirm') return route.continue();
		const response = await route.fetch();
		expect(response.status()).toBe(200);
		announceBuild();
		await released;
		await route.fulfill({ response });
	});
	await openWorkflowForm(page, datasetId);
	await openWorkflow(page);
	const order: string[] = [];
	page.on('load', () => order.push('reload'));
	page.on('response', (response) => {
		if (response.url().endsWith('/api/work/command') && intent(response.request()) === 'confirm')
			order.push('receipt');
	});
	await page.getByRole('button', { name: 'Confirm & next' }).click();
	try {
		await expect(
			page.getByText('Labello was updated. This tab reloads as soon as your work is saved.')
		).toBeVisible();
		expect(order).toEqual([]);
	} finally {
		deliverReceipt();
	}
	await expect.poll(() => order).toEqual(['receipt', 'reload']);
});

test('a live queue resize releases only surplus reservations and refills after growth', async ({
	page
}) => {
	await signIn(page);
	const datasetId = uniqueDataset('queue-size');
	await seedDataset(page, datasetId, 4);
	const path = `/datasets/${datasetId}/configuration`;
	const resize = async (preloadQueueSize: number) => {
		const config = (await ok(page, 'GET', path)) as Record<string, unknown>;
		await ok(page, 'PUT', path, { json: { ...config, preloadQueueSize } });
	};
	await openWorkflowForm(page, datasetId);
	const reservations: string[] = [];
	page.on('response', async (response) => {
		if (!response.url().endsWith('/api/work/acquire')) return;
		if (!(response.request().postDataJSON() as { prefetch?: boolean }).prefetch) return;
		const { item } = (await response.json()) as { item?: { assignmentId: string } };
		if (item) reservations.push(item.assignmentId);
	});
	const displayed = page.waitForResponse('**/api/work/display');
	await openWorkflow(page, 'Ball boxes', 'Overview');
	const { assignmentId } = (await (await displayed).json()) as { assignmentId: string };
	await expect.poll(() => reservations.length).toBe(2);
	await expect(page.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();
	const cleanup = page.waitForResponse('**/api/work/release?unseenOnly=true', { timeout: 8000 });
	await resize(1);
	const released = await cleanup;
	expect(released.status()).toBe(200);
	const { item } = released.request().postDataJSON() as { item: { assignmentId: string } };
	expect(item.assignmentId).toBe(reservations[1]);
	expect(item.assignmentId).not.toBe(assignmentId);
	await resize(2);
	await expect.poll(() => reservations.length).toBe(3);
	const command = page.waitForRequest('**/api/work/command');
	await page.getByRole('button', { name: 'Confirm no objects' }).click();
	const decision = (await command).postDataJSON() as {
		target: { item: { assignmentId: string } };
		nextReservation?: { assignmentId: string };
	};
	expect(decision.target.item.assignmentId).toBe(assignmentId);
	expect(decision.nextReservation?.assignmentId).toBe(reservations[0]);
});

test('a failed next claim leaves the confirmed Overview recorded once', async ({ page }) => {
	await signIn(page);
	const datasetId = uniqueDataset('claim-failure');
	const images = await seedDataset(page, datasetId, 2);
	const configPath = `/datasets/${datasetId}/configuration`;
	const config = (await ok(page, 'GET', configPath)) as Record<string, unknown>;
	await ok(page, 'PUT', configPath, { json: { ...config, preloadQueueSize: 1 } });
	await openWorkflowForm(page, datasetId);
	const displayed = page.waitForResponse('**/api/work/display');
	await openWorkflow(page, 'Ball boxes', 'Overview');
	const display = await displayed;
	const image = (display.request().postDataJSON() as { item: { imageId: string } }).item.imageId;
	expect(images).toContain(image);
	const other = images.find((id) => id !== image)!;
	// Exclusive creation limits fault injection to this test's unused lease path.
	const binding = join(
		process.env.LABELLO_E2E_FIXTURE_DATASETS!,
		datasetId,
		'.labello',
		'workspaces',
		other
	);
	await writeFile(binding, 'fixture', { flag: 'wx' });
	const command = page.waitForResponse(
		(response) =>
			response.url().endsWith('/api/work/command') && intent(response.request()) === 'confirm'
	);
	try {
		await page.getByRole('button', { name: 'Confirm no objects' }).click();
		const result = await command;
		const decision: unknown = await result.json();
		expect(decision).toMatchObject({ outcome: 'confirmed', next: { outcome: 'retryLater' } });
		const annotations = `/datasets/${datasetId}/inspect/${image}/annotations`;
		const beforeRetry = (await ok(page, 'GET', annotations)) as { sequence: string };
		const replay = await send(page, 'POST', '/work/command', {
			json: result.request().postDataJSON()
		});
		expect(replay.status).toBe(200);
		expect(replay.body).toEqual(decision);
		expect(await ok(page, 'GET', annotations)).toMatchObject({ sequence: beforeRetry.sequence });
	} finally {
		await unlink(binding);
	}
});
