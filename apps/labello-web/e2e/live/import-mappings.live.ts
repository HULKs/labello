import { appendFileSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type {
	Configuration,
	InspectionPage,
	InspectionAnnotations
} from '../../src/lib/api/contract';
import { yoloFolder } from '../folders';
import { ok, png, signIn } from './seed';

test('keeps edited class and workflow identities and ordered template states through publication', async ({
	page
}, info) => {
	const folder = yoloFolder(info.outputPath('files'), 'mapped-robots', 4);
	const label = join(folder, 'labels/train/frame_0001.txt');
	appendFileSync(label, readFileSync(label, 'utf8').repeat(12));
	await signIn(page);
	await page.goto('/datasets/new');
	await page.getByTestId('folder-input').setInputFiles(folder);
	const panel = page.getByTestId('import-panel');
	await panel.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
	const checked = panel.getByTestId('check-state');
	await expect(checked).toHaveText('Checked against the uploaded files.');
	const options = panel
		.locator('details')
		.filter({ has: page.getByText('Labels and workflows for robot', { exact: true }) });
	await options.locator('summary').click();
	await options.scrollIntoViewIfNeeded();
	await options.screenshot({ path: info.outputPath('mapping-options.png') });
	for (const [label, value] of [
		['Class ID', 'robot-entry'],
		['Box workflow ID', 'robot-boxes']
	] as const) {
		await options.getByLabel(label, { exact: true }).fill(value);
		await options.getByLabel(label, { exact: true }).blur();
	}
	await options.getByLabel('Keypoints', { exact: true }).selectOption('template');
	await options.getByLabel('Keypoint names').fill('nose, tail, foot');
	await options.getByLabel('Keypoint names').blur();
	await options.getByLabel('Keypoint workflow ID').fill('robot-points');
	await options.getByLabel('tail state').selectOption('hidden');
	await options.getByLabel('foot state').selectOption('absent');
	await options.getByLabel('nose: from the left, 0 to 1').fill('0.25');
	await options.getByLabel('nose: from the left, 0 to 1').blur();
	await expect(checked).toHaveText('Checked against the uploaded files.');
	await page.reload();
	await options.locator('summary').click();
	await expect(options.getByLabel('Class ID', { exact: true })).toHaveValue('robot-entry');
	await expect(options.getByLabel('Keypoint workflow ID')).toHaveValue('robot-points');
	await expect(options.getByLabel('tail state')).toHaveValue('hidden');
	await expect(options.getByLabel('foot state')).toHaveValue('absent');
	await options.screenshot({ path: info.outputPath('mapped-template.png') });
	await panel.getByText('Examples for yolo_duplicate_row', { exact: true }).click();
	await expect(panel.getByText(/Page 1 ·/)).toBeVisible();
	await panel.getByRole('button', { name: 'Next examples' }).click();
	await expect(panel.getByText(/Page 2 ·/)).toBeVisible();
	await panel
		.locator('details')
		.filter({ has: page.getByText('Examples for yolo_duplicate_row', { exact: true }) })
		.screenshot({ path: info.outputPath('occurrences.png') });
	const severity = panel.getByLabel('Example severity');
	const filtered = page.waitForRequest((r) => {
		const url = new URL(r.url());
		return (
			url.pathname.endsWith('/diagnostics') &&
			url.searchParams.get('severity') === 'info' &&
			url.searchParams.get('code') === 'yolo_duplicate_row' &&
			!url.searchParams.has('cursor')
		);
	});
	await severity.selectOption('info');
	await filtered;
	await expect(panel.getByText('Page 1 · 0 occurrences')).toBeVisible();
	await severity.selectOption('error');
	await expect(panel.getByText('Page 1 · 12 occurrences')).toBeVisible();
	await panel
		.getByRole('combobox', { name: /What to do.*duplicate rows/i })
		.selectOption('deduplicate');
	await expect(checked).toHaveText('Checked against the uploaded files.');
	await expect(panel.getByText('Examples for yolo_duplicate_row', { exact: true })).toHaveCount(0);
	await panel.getByText('Examples for yolo_duplicate_row_deduplicated', { exact: true }).click();
	await expect(panel.getByText(/Page 1 · 12 occurrences/)).toBeVisible();
	const consent = panel.getByLabel('I understand what happens to these.');
	for (const input of await consent.all()) await input.check();
	await expect(checked).toHaveText('Checked against the uploaded files.');
	await page.setViewportSize({ width: 390, height: 844 });
	const position = options.getByLabel('nose: from the left, 0 to 1');
	await position.fill('0.875');
	await position.blur();
	await expect(checked).toHaveText('Checked against the uploaded files.');
	for (const input of await consent.all()) await expect(input).not.toBeChecked();
	await expect(panel.getByRole('button', { name: 'Import dataset' })).toHaveAttribute(
		'aria-disabled',
		'true'
	);
	await panel.getByTestId('findings').screenshot({ path: info.outputPath('changed-mapping.png') });
	for (const input of await consent.all()) await input.check();
	await panel.getByRole('button', { name: 'Import dataset' }).click();
	await expect(page).toHaveURL(/datasets\/mapped-robots/);
	const response = await page.request.get('/api/datasets/mapped-robots/configuration');
	expect(response.ok()).toBe(true);
	const config = (await response.json()) as Configuration;
	expect(config.tasks).toEqual(
		expect.arrayContaining(
			['robot-boxes', 'robot-points'].map((taskId) =>
				expect.objectContaining({ taskId, classIds: ['robot-entry'] })
			)
		)
	);
	const path = '/datasets/mapped-robots';
	const catalog = (await ok(page, 'GET', path + '/inspect')) as InspectionPage;
	const example = catalog.items.find((row) => row.fileName.endsWith('frame_0001.png'));
	expect(example).toBeDefined();
	const annotations = (await ok(
		page,
		'GET',
		path + '/inspect/' + example!.imageId + '/annotations'
	)) as InspectionAnnotations;
	const pose = annotations.items.find((row) => row.workflowId === 'robot-points')?.geometry;
	if (pose?.type !== 'skeleton') throw new Error('Expected the published template pose');
	expect(pose.geometry.keypoints.map((p) => [p.name, p.state])).toEqual([
		['nose', 'visible'],
		['tail', 'hidden'],
		['foot', 'absent']
	]);
	expect(pose.geometry.keypoints[0]?.point?.x).toBeCloseTo(0.59375);
});

test('reloads and publishes the selected envelope dimensions and hidden point policy', async ({
	page
}, info) => {
	const folder = info.outputPath('mapped-envelope');
	for (const path of ['images/train', 'labels/train'])
		mkdirSync(join(folder, path), { recursive: true });
	writeFileSync(
		join(folder, 'data.yaml'),
		'path: .\ntrain: images/train\nnames: [robot]\nkpt_shape: [2, 3]\nkpt_names:\n  0: [nose, tail]\n'
	);
	writeFileSync(join(folder, 'images/train/frame.png'), png(100, 100));
	writeFileSync(join(folder, 'labels/train/frame.txt'), '0 0.5 0.5 0.5 0.5 0.4 0.4 2 0.6 0.6 1\n');
	await signIn(page);
	await page.goto('/datasets/new');
	await page.getByTestId('folder-input').setInputFiles(folder);
	const panel = page.getByTestId('import-panel');
	await panel.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
	const checked = panel.getByTestId('check-state');
	await expect(checked).toHaveText('Checked against the uploaded files.');
	const options = panel
		.locator('details')
		.filter({ has: page.getByText('Labels and workflows for robot', { exact: true }) });
	await options.locator('summary').click();
	await options.getByLabel('Boxes', { exact: true }).selectOption('keypoints');
	const padding = options.getByLabel('Envelope padding ratio');
	const pixels = options.getByLabel('Minimum envelope padding (pixels)');
	const hidden = options.getByLabel('Include hidden points in the envelope');
	await padding.fill('0.1');
	await padding.blur();
	await pixels.fill('8');
	await pixels.blur();
	await hidden.setChecked(true);
	await expect(checked).toHaveText('Checked against the uploaded files.');
	await page.reload();
	await options.locator('summary').click();
	await expect(padding).toHaveValue('0.1');
	await expect(pixels).toHaveValue('8');
	await expect(hidden).toBeChecked();
	await options.screenshot({ path: info.outputPath('envelope.png') });
	for (const input of await panel.getByLabel('I understand what happens to these.').all())
		await input.check();
	await panel.getByRole('button', { name: 'Import dataset' }).click();
	await expect(page).toHaveURL(/datasets\/mapped-envelope/);
	const dataset = '/datasets/mapped-envelope';
	const catalog = (await ok(page, 'GET', dataset + '/inspect')) as InspectionPage;
	const image = (await ok(
		page,
		'GET',
		dataset + '/inspect/' + catalog.items[0]!.imageId + '/annotations'
	)) as InspectionAnnotations;
	const box = image.items.find((row) => row.geometry.type === 'bounding_box')?.geometry;
	if (box?.type !== 'bounding_box') throw new Error('Expected the published envelope');
	expect(box.geometry.x).toBeCloseTo(0.32);
	expect(box.geometry.y).toBeCloseTo(0.32);
	expect(box.geometry.width).toBeCloseTo(0.36);
	expect(box.geometry.height).toBeCloseTo(0.36);
});
