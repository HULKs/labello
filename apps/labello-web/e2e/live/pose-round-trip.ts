import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, type Page } from '@playwright/test';
import type {
	Configuration,
	InspectionAnnotations,
	InspectionPage
} from '../../src/lib/api/contract';
import { ok, uniqueDataset } from './seed';

async function readPoses(page: Page, dataset: string, workflow?: string) {
	const path = `/datasets/${dataset}`;
	const { items } = (await ok(page, 'GET', `${path}/inspect`)) as InspectionPage;
	expect(items).toHaveLength(1);
	const annotations = (await ok(
		page,
		'GET',
		`${path}/inspect/${items[0]!.imageId}/annotations`
	)) as InspectionAnnotations;
	expect(annotations.nextAfter).toBeFalsy();
	const { labelClasses } = (await ok(page, 'GET', `${path}/configuration`)) as Configuration;
	return annotations.items.flatMap((item) => {
		if ((workflow && item.workflowId !== workflow) || item.geometry.type !== 'skeleton') return [];
		const label = labelClasses.find((label) => label.classId === item.classId);
		expect(label).toBeDefined();
		return [
			{
				label: label!.name,
				points: item.geometry.geometry.keypoints.map(({ name, state, point }) => ({
					name,
					state,
					point: point ? [point.x, point.y] : null
				}))
			}
		];
	});
}

export async function roundTripConvertedPoses(page: Page, dataset: string, output: string) {
	const workflow = 'posed-robots';
	const before = await readPoses(page, dataset, workflow);
	expect(before).toHaveLength(2);
	await page.goto(`/datasets/${dataset}/admin/exports`);
	await page.getByRole('radio', { name: 'YOLO pose' }).click();
	await page
		.getByRole('group', { name: 'Classes from Robot pose' })
		.getByRole('checkbox')
		.uncheck();
	await page
		.getByRole('group', { name: `Classes from ${workflow}` })
		.getByRole('checkbox')
		.check();
	await expect(page.getByTestId('export-preview-state')).toHaveText('Matches the options above.');
	await expect(page.getByTestId('export-summary')).toContainText(/Images\s*1/);
	await page.getByRole('button', { name: 'Export', exact: true }).click();
	const recent = page.getByRole('list', { name: 'Recent exports' }).getByRole('listitem').first();
	await expect(recent).toContainText('Ready', { timeout: 30_000 });
	const href = await recent.getByRole('link', { name: /Download export/ }).getAttribute('href');
	const archive = await page.request.get(href!);
	expect(archive.status()).toBe(200);
	const file = join(output, 'poses.zip');
	await writeFile(file, await archive.body());
	const folder = join(output, 'converted');
	// Only the fixture's own export is unpacked. Import consumes the extracted folder.
	await promisify(execFile)('python3', ['-m', 'zipfile', '-e', file, folder]);
	await page.goto('/datasets/new');
	await page.getByTestId('folder-input').setInputFiles(folder);
	const form = page.getByTestId('import-panel');
	await expect(form.getByText('All files uploaded.')).toBeVisible();
	await expect(form.getByRole('textbox', { name: 'Name' })).not.toHaveValue('');
	const destination = uniqueDataset('converted-poses');
	await form.getByRole('textbox', { name: 'ID' }).fill(destination);
	await form.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
	await expect(form.getByTestId('check-state')).toHaveText('Checked against the uploaded files.');
	await form.getByRole('button', { name: 'Import dataset' }).click();
	await expect(page).toHaveURL(`/datasets/${destination}/annotate`, { timeout: 30_000 });
	const after = await readPoses(page, destination);
	expect(after).toHaveLength(before.length);
	// The two guides have distinct first-slot states, so they can be paired after import
	// without depending on annotation IDs, row order or retained workflow history.
	expect(before.map((pose) => pose.points[0]?.state).sort()).toEqual(['absent', 'visible']);
	for (const pose of before) {
		const actual = after.find((entry) => entry.points[0]?.state === pose.points[0]?.state);
		expect(actual?.label).toBe(pose.label);
		expect(actual?.points).toHaveLength(pose.points.length);
		for (const [index, point] of pose.points.entries()) {
			const recovered = actual!.points[index]!;
			expect([recovered.name, recovered.state]).toEqual([point.name, point.state]);
			if (point.point) {
				expect(recovered.point).toHaveLength(2);
				for (const [axis, coordinate] of point.point.entries()) {
					expect(Math.abs(recovered.point![axis]! - coordinate)).toBeLessThanOrEqual(1e-6);
				}
			} else {
				expect(recovered.point).toBeNull();
			}
		}
	}
}
