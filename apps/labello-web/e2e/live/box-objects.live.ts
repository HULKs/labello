import { deflateSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';

const taskId = 'bounding_box:ball';

/** A small opaque RGBA PNG, generated so the test carries no binary fixture. */
function png(width: number, height: number): Buffer {
	const crcTable = Array.from({ length: 256 }, (_, n) => {
		let c = n;
		for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		return c >>> 0;
	});
	const crc = (bytes: Buffer) => {
		let c = 0xffffffff;
		for (const byte of bytes) c = (crcTable[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
		return (c ^ 0xffffffff) >>> 0;
	};
	const chunk = (type: string, data: Buffer) => {
		const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
		const out = Buffer.alloc(body.length + 8);
		out.writeUInt32BE(data.length, 0);
		body.copy(out, 4);
		out.writeUInt32BE(crc(body), body.length + 4);
		return out;
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, 6, 0, 0, 0], 8);
	const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 4, 0x60)]);
	const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', header),
		chunk('IDAT', pixels),
		chunk('IEND', Buffer.alloc(0))
	]);
}

interface Sent {
	status: number;
	body: unknown;
}

type Body =
	{ json: unknown } | { file: { field: string; name: string; type: string; base64: string } };

/**
 * Sends an authenticated API request from inside the page. The session's
 * CSRF value is read and used in the browser only, so it never reaches
 * Playwright's call logs, error messages or test artifacts.
 */
async function send(page: Page, method: string, path: string, body?: Body): Promise<Sent> {
	const sent = await page.evaluate(
		async ({ method, path, body }) => {
			const me = (await (await fetch('/api/me')).json()) as { csrfToken: string };
			const headers: Record<string, string> = { 'x-csrf-token': me.csrfToken };
			let payload: BodyInit | undefined;
			if (body && 'json' in body) {
				headers['content-type'] = 'application/json';
				payload = JSON.stringify(body.json);
			} else if (body) {
				const bytes = Uint8Array.from(atob(body.file.base64), (char) => char.charCodeAt(0));
				payload = new FormData();
				payload.append(
					body.file.field,
					new Blob([bytes], { type: body.file.type }),
					body.file.name
				);
			}
			const response = await fetch(`/api${path}`, { method, headers, body: payload });
			const text = await response.text();
			return { status: response.status, text };
		},
		{ method, path, body }
	);
	return { status: sent.status, body: parseBody(sent.text) };
}

/** Keep plain-text rejections (such as a body extractor's) readable in assertions. */
function parseBody(text: string): unknown {
	if (!text) return null;
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return text;
	}
}

async function ok(page: Page, method: string, path: string, body?: Body): Promise<unknown> {
	const sent = await send(page, method, path, body);
	expect(sent.status, `${method} ${path}: ${JSON.stringify(sent.body)}`).toBeLessThan(300);
	return sent.body;
}

/**
 * Seed one bounding-box object through the current administration routes. The
 * form write echoes the opening `expectedRevision` with every other field.
 */
async function seedOneObject(page: Page, datasetId: string, size = { width: 8, height: 6 }) {
	await ok(page, 'POST', '/datasets', {
		json: { datasetId, name: 'Playwright', adminUserId: 'admin' }
	});
	const metadata = (await ok(page, 'GET', `/datasets/${datasetId}/admin`)) as Record<
		string,
		unknown
	>;
	await ok(page, 'PUT', `/datasets/${datasetId}/admin`, {
		json: {
			...metadata,
			labelClasses: [{ classId: 'ball', name: 'Ball', color: '#FF9A2E', description: null }],
			tasks: [
				{
					taskId,
					name: 'Ball boxes',
					annotationType: 'bounding_box',
					classIds: ['ball'],
					instructions: { title: 'Box every ball', exampleText: '', exampleImages: [] },
					skeleton: null,
					review: { workflow: 'approval', allowReviewerCorrections: false },
					prelabelConfigIds: [],
					enabled: true
				}
			]
		}
	});
	await ok(page, 'POST', `/datasets/${datasetId}/uploads?root=uploads/e2e&ingest=true`, {
		file: {
			field: 'files',
			name: 'frame.png',
			type: 'image/png',
			base64: png(size.width, size.height).toString('base64')
		}
	});
	const images = (await ok(page, 'GET', `/datasets/${datasetId}/images`)) as {
		items: { image: { imageId: string } }[];
	};
	const imageId = images.items[0]?.image.imageId;
	expect(imageId).toBeTruthy();
	const now = new Date().toISOString();
	await ok(page, 'POST', `/datasets/${datasetId}/images/${imageId}/admin/events`, {
		json: {
			payload: {
				kind: 'annotation_version_created',
				annotation: {
					annotationId: 'ann_e2e',
					version: 1,
					taskId,
					classId: 'ball',
					type: 'bounding_box',
					source: { source: 'human' },
					geometry: {
						type: 'bounding_box',
						geometry: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }
					},
					authorUserId: 'admin',
					createdAt: now,
					updatedAt: now,
					deleted: false
				},
				previous_version: null,
				reason: null
			}
		}
	});
}

/** Sign in from the entry point, which sends a signed-out visitor to sign in first. */
async function signIn(page: Page) {
	await page.goto('/');
	await expect(page).toHaveURL(/\/login$/);
	await page.getByRole('button', { name: 'Sign in as local administrator' }).click();
	await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
}

/** Open the dataset's Annotate screen, which offers the workflow form while no workflow is chosen. */
async function openWorkflowForm(page: Page, datasetId: string) {
	await page.goto(`/datasets/${datasetId}/annotate`);
	await expect(page.getByRole('heading', { name: 'Open a workflow' })).toBeVisible();
}

test('acquires, displays and confirms a real box object across a stale revision', async ({
	page
}) => {
	await signIn(page);
	const datasetId = 'e2e';
	await seedOneObject(page, datasetId);

	await openWorkflowForm(page, datasetId);
	const displayed = page.waitForResponse('**/api/work/box-objects/display');
	await page.getByLabel('Workflow ID').fill(taskId);
	await page.getByRole('button', { name: 'Start labeling' }).click();
	await expect(page.getByRole('heading', { name: 'Box drawn by an annotator' })).toBeVisible();
	const target = (await displayed).request().postDataJSON() as Record<string, string>;
	const confirm = page.getByRole('button', { name: 'Confirm & next' });
	await expect(confirm).toHaveAttribute('aria-disabled', 'false');

	// Another tab opening the same item renews it, so this tab's revision is stale.
	await ok(page, 'POST', '/work/box-objects/display', { json: target });
	await confirm.click();
	await expect(page.getByRole('alert').filter({ hasText: 'This object changed' })).toBeVisible();
	await expect(confirm).toHaveAttribute('aria-disabled', 'true');

	await page.getByRole('button', { name: 'Reload object' }).click();
	await expect(confirm).toHaveAttribute('aria-disabled', 'false');
	const committed = page.waitForResponse('**/api/work/box-objects/confirm');
	await confirm.click();
	await expect(page.getByRole('heading', { name: 'No objects need confirming' })).toBeVisible();

	// Replaying the committed command returns its original receipt.
	const first = await committed;
	const replay = await send(page, 'POST', '/work/box-objects/confirm', {
		json: first.request().postDataJSON() as unknown
	});
	expect(replay.status).toBe(200);
	expect(replay.body).toEqual(await first.json());
});

test('shows the real Data Saver preview and swaps in original detail without moving the view', async ({
	page
}) => {
	await page.goto('/');
	await page.getByRole('button', { name: 'Sign in as local administrator' }).click();
	await expect(page.getByRole('heading', { name: 'Open a workflow' })).toBeVisible();
	const datasetId = 'e2e-canvas';
	await seedOneObject(page, datasetId, { width: 1600, height: 1200 });
	await page.getByLabel('Dataset ID').fill(datasetId);
	await page.getByLabel('Workflow ID').fill(taskId);
	await page.getByRole('button', { name: 'Start labeling' }).click();
	await expect(page.getByRole('heading', { name: 'Box drawn by an annotator' })).toBeVisible();

	// The server's Data Saver preview (1280 wide), laid out in original pixels.
	const canvas = page.getByRole('application', { name: 'Annotation canvas' });
	const image = canvas.locator('img');
	await expect(image).toHaveAttribute('data-quality', 'preview');
	const pixels = () =>
		image.evaluate((element: HTMLImageElement) => ({
			natural: element.naturalWidth,
			laidOut: element.style.width
		}));
	expect(await pixels()).toEqual({ natural: 1280, laidOut: '1600px' });
	await expect(page.getByTestId('detail-status')).toHaveText('Data Saver preview');

	await canvas.focus();
	await page.keyboard.press('+');
	const zoom = await canvas.getAttribute('data-zoom');
	expect(Number(zoom)).toBeCloseTo(1.25, 6);
	const transform = await image.evaluate((element: HTMLImageElement) => element.style.transform);

	await page.getByRole('button', { name: 'Load original detail' }).click();
	await expect(image).toHaveAttribute('data-quality', 'original');
	await expect(page.getByTestId('detail-status')).toHaveText('Showing original pixels');
	expect(await pixels()).toEqual({ natural: 1600, laidOut: '1600px' });
	await expect(canvas).toHaveAttribute('data-zoom', zoom!);
	expect(await image.evaluate((element: HTMLImageElement) => element.style.transform)).toBe(
		transform
	);
	await expect(page.getByRole('button', { name: 'Load original detail' })).toHaveAttribute(
		'aria-disabled',
		'true'
	);
});

/** Client-side navigation, as an in-app link would do it. */
async function navigateInApp(page: Page, href: string) {
	await page.evaluate((target) => {
		const link = document.createElement('a');
		link.href = target;
		document.body.append(link);
		link.click();
		link.remove();
	}, href);
}

for (const leave of ['Back', 'a different workflow'] as const) {
	test(`a held next acquire announces nothing after leaving for ${leave}`, async ({ page }) => {
		await signIn(page);
		const datasetId = leave === 'Back' ? 'e2e-back' : 'e2e-elsewhere';
		await seedOneObject(page, datasetId);

		// Hold the response to the automatic acquire after the confirmation.
		let acquires = 0;
		let release: () => void = () => {};
		const released = new Promise<void>((done) => (release = done));
		const held = new Promise<void>((resolve) => {
			void page.route('**/api/work/box-objects/acquire', async (route) => {
				acquires += 1;
				if (acquires !== 2) return route.continue();
				const response = await route.fetch();
				resolve();
				await released;
				await route.fulfill({ response });
			});
		});

		await openWorkflowForm(page, datasetId);
		await page.getByLabel('Workflow ID').fill(taskId);
		await page.getByRole('button', { name: 'Start labeling' }).click();
		const confirm = page.getByRole('button', { name: 'Confirm & next' });
		await expect(confirm).toHaveAttribute('aria-disabled', 'false');
		const status = page.getByTestId('work-status');
		await confirm.click();
		await held;
		await expect(status).toHaveText('Confirmed. Finding the next object.');

		await page.getByRole('link', { name: 'Labello' }).click();
		await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
		if (leave === 'Back') await page.goBack();
		else await navigateInApp(page, `/datasets/${datasetId}/annotate?workflow=bounding_box:other`);
		const idle = page.getByRole('heading', { name: 'Nothing reserved for you yet' });
		await expect(idle).toBeVisible();
		await expect(status).toHaveText('');

		const answered = page.waitForResponse('**/api/work/box-objects/acquire');
		release();
		expect((await answered).ok()).toBe(true);
		// Give the obsolete continuation every chance to run before checking.
		await page.waitForTimeout(300);
		await expect(status).toHaveText('');
		await expect(idle).toBeVisible();
		expect(acquires).toBe(2);
	});
}
