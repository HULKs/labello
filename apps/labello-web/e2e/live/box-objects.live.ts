import { deflateSync } from 'node:zlib';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const datasetId = 'e2e';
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

async function ok(response: Awaited<ReturnType<APIRequestContext['get']>>) {
	expect(response.status(), await response.text()).toBeLessThan(300);
	return response;
}

/** Seed one bounding-box object through the current administration routes. */
async function seedOneObject(page: Page) {
	const request = page.request;
	const me = (await (await ok(await request.get('/api/me'))).json()) as { csrfToken: string };
	const headers = { 'x-csrf-token': me.csrfToken };
	await ok(
		await request.post('/api/datasets', {
			headers,
			data: { datasetId, name: 'Playwright', adminUserId: 'admin' }
		})
	);
	const metadata = (await (
		await ok(await request.get(`/api/datasets/${datasetId}/admin`))
	).json()) as Record<string, unknown>;
	await ok(
		await request.put(`/api/datasets/${datasetId}/admin`, {
			headers,
			data: {
				name: metadata.name,
				imageRoots: metadata.imageRoots,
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
				],
				roleAssignments: metadata.roleAssignments,
				imbalance: metadata.imbalance,
				prelabelConfigs: metadata.prelabelConfigs
			}
		})
	);
	await ok(
		await request.post(`/api/datasets/${datasetId}/uploads?root=uploads/e2e&ingest=true`, {
			headers,
			multipart: { files: { name: 'frame.png', mimeType: 'image/png', buffer: png(8, 6) } }
		})
	);
	const images = (await (
		await ok(await request.get(`/api/datasets/${datasetId}/images`))
	).json()) as {
		items: { image: { imageId: string } }[];
	};
	const imageId = images.items[0]?.image.imageId;
	expect(imageId).toBeTruthy();
	const now = new Date().toISOString();
	await ok(
		await request.post(`/api/datasets/${datasetId}/images/${imageId}/admin/events`, {
			headers,
			data: {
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
		})
	);
	return headers;
}

test('acquires, displays and confirms a real box object across a stale revision', async ({
	page
}) => {
	await page.goto('/');
	await page.getByRole('button', { name: 'Sign in as local administrator' }).click();
	await expect(page.getByRole('heading', { name: 'Open a workflow' })).toBeVisible();
	const headers = await seedOneObject(page);

	const displayed = page.waitForResponse('**/api/work/box-objects/display');
	await page.getByLabel('Dataset ID').fill(datasetId);
	await page.getByLabel('Workflow ID').fill(taskId);
	await page.getByRole('button', { name: 'Start labeling' }).click();
	await expect(page.getByRole('heading', { name: 'Box drawn by an annotator' })).toBeVisible();
	const target = (await displayed).request().postDataJSON() as Record<string, string>;
	const confirm = page.getByRole('button', { name: 'Confirm & next' });
	await expect(confirm).toHaveAttribute('aria-disabled', 'false');

	// Another tab opening the same item renews it, so this tab's revision is stale.
	await ok(await page.request.post('/api/work/box-objects/display', { headers, data: target }));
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
	const replay = await page.request.post('/api/work/box-objects/confirm', {
		headers,
		data: first.request().postDataJSON() as unknown
	});
	expect(replay.status()).toBe(200);
	expect(await replay.json()).toEqual(await first.json());
});
