import { deflateSync } from 'node:zlib';
import { expect, type Page } from '@playwright/test';

export const taskId = 'bounding_box:ball';

/** A small opaque RGBA PNG, generated so the test carries no binary fixture. */
export function png(width: number, height: number): Buffer {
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
export async function send(page: Page, method: string, path: string, body?: Body): Promise<Sent> {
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

export async function ok(page: Page, method: string, path: string, body?: Body): Promise<unknown> {
	const sent = await send(page, method, path, body);
	expect(sent.status, `${method} ${path}: ${JSON.stringify(sent.body)}`).toBeLessThan(300);
	return sent.body;
}

/**
 * Seed one bounding-box object through the current administration routes. The
 * form write echoes the opening `expectedRevision` with every other field.
 */
export async function seedOneObject(
	page: Page,
	datasetId: string,
	size = { width: 1600, height: 1200 },
	annotationIds = ['ann_e2e']
) {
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
	for (const [index, annotationId] of annotationIds.entries())
		await ok(page, 'POST', `/datasets/${datasetId}/images/${imageId}/admin/events`, {
			json: {
				payload: {
					kind: 'annotation_version_created',
					annotation: {
						annotationId,
						version: 1,
						taskId,
						classId: 'ball',
						type: 'bounding_box',
						source: { source: 'human' },
						geometry: {
							type: 'bounding_box',
							geometry: {
								x: index ? 0.02 : 0.25,
								y: index ? 0.02 : 0.25,
								width: index ? 0.1 : 0.5,
								height: index ? 0.1 : 0.5
							}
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

/** Sign in with the loopback development login and seed one object in `datasetId`. */
/** Sign in from the entry point, which sends a signed-out visitor to sign in first. */
export async function signIn(page: Page) {
	await page.goto('/');
	await expect(page).toHaveURL(/\/login$/);
	await page.getByRole('button', { name: 'Sign in as local administrator' }).click();
	await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
}

/** Open the dataset's Annotate screen, which lists its workflows while none is chosen. */
export async function openWorkflowForm(page: Page, datasetId: string) {
	await page.goto(`/datasets/${datasetId}/annotate`);
	await expect(page.getByRole('heading', { name: 'Choose a workflow' })).toBeVisible();
}

/** Open a workflow's pass from the list: the press that starts work there. */
export async function openWorkflow(page: Page, name = 'Ball boxes', pass = 'Objects') {
	await page.getByRole('link', { name: `${name}, ${pass}` }).click();
}

export async function signInAndSeed(page: Page, datasetId: string) {
	await signIn(page);
	await seedOneObject(page, datasetId);
}

/** Client-side navigation, as an in-app link would do it. */
export async function navigateInApp(page: Page, href: string) {
	await page.evaluate((target) => {
		const link = document.createElement('a');
		link.href = target;
		document.body.append(link);
		link.click();
		link.remove();
	}, href);
}

let datasets = 0;
/** A dataset ID no earlier journey on this server used, so journeys can repeat. */
export function uniqueDataset(base: string): string {
	datasets += 1;
	return `${base}-${Date.now().toString(36)}-${datasets}`;
}
