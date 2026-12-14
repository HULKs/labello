import { expect, test } from '@playwright/test';
import { cocoFolder, yoloFolder } from '../folders';
import { signIn } from './seed';

test('a browser import browses only descriptors of its edited profile and keeps the selected COCO image', async ({
	page
}, info) => {
	const folder = yoloFolder(info.outputPath('files'), 'mixed-sources');
	cocoFolder(folder);
	await signIn(page);
	await page.goto('/datasets/new');
	await page.getByTestId('folder-input').setInputFiles(folder);
	const panel = page.getByTestId('import-panel');
	await expect(panel.getByText('All files uploaded.')).toBeVisible();
	const profile = panel.getByLabel('Format', { exact: true });
	await profile.selectOption('ultralytics_yolo_detect_v1');
	const browse = panel.getByRole('button', { name: 'Browse staged descriptors' });
	await browse.click();
	const descriptors = page.getByRole('dialog', { name: 'Browse staged descriptors' });
	await expect(descriptors.getByRole('button', { name: 'data.yaml', exact: true })).toBeEnabled();
	await expect(descriptors.getByRole('button', { name: 'coco/', exact: true })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await profile.selectOption('coco_instances_gt_v1');
	await browse.click();
	await descriptors.getByRole('button', { name: 'coco/', exact: true }).click();
	await descriptors.getByRole('button', { name: 'annotations/', exact: true }).click();
	await descriptors.getByRole('button', { name: 'instances_train.json', exact: true }).click();
	await panel.getByRole('button', { name: /Browse images for/ }).click();
	const images = page.getByRole('dialog', { name: /Browse images for/ });
	await images.getByRole('button', { name: 'coco/', exact: true }).click();
	await images.getByRole('button', { name: 'images/', exact: true }).click();
	await images.getByRole('button', { name: 'ball.png', exact: true }).click();
	await panel.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
	await expect(panel.getByTestId('check-state')).toHaveText('Checked against the uploaded files.');
	await page.reload();
	await expect(profile).toHaveValue('coco_instances_gt_v1');
	await expect(panel.getByRole('combobox', { name: /Image folder for/ })).toHaveValue(
		'coco/images/ball.png'
	);
	await panel.getByRole('button', { name: 'Import dataset' }).click();
	await expect(page).toHaveURL(/datasets\/mixed-sources/);
});
