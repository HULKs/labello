import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { liveApiPort, liveWebPort } from './ports';
import { png } from './seed';

const run = promisify(execFile);

/** A dataset on the v4 storage version, which stores Not present answers and conversions. */
export const upgradedDataset = 'e2e-upgraded';
export const discoveryDataset = 'e2e-discoveries';
export const tools = ['labello-replay-capture', 'labello-upgrade'] as const;

const api = `http://127.0.0.1:${liveApiPort}`;

/** Two robot boxes on one image, and a pose workflow without work of its own. */
export async function seedUpgradeable(id = upgradedDataset): Promise<void> {
	const login = await fetch(`${api}/auth/local-admin`, {
		method: 'POST',
		headers: { origin: `http://127.0.0.1:${liveWebPort}` }
	});
	if (!login.ok) throw new Error(`local sign-in answered ${login.status}`);
	const cookie = login.headers
		.getSetCookie()
		.map((entry) => entry.split(';')[0])
		.join('; ');
	const { csrfToken } = (await login.json()) as { csrfToken: string };
	async function send(method: string, path: string, body?: unknown): Promise<unknown> {
		const form = body instanceof FormData;
		const response = await fetch(`${api}${path}`, {
			method,
			headers: {
				cookie,
				origin: `http://127.0.0.1:${liveWebPort}`,
				'x-csrf-token': csrfToken,
				...(body && !form ? { 'content-type': 'application/json' } : {})
			},
			body: form ? body : body ? JSON.stringify(body) : undefined
		});
		if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}`);
		const text = await response.text();
		return text ? (JSON.parse(text) as unknown) : null;
	}

	const dataset = `/datasets/${id}`;
	await send('POST', '/datasets', {
		datasetId: id,
		name: 'Upgraded',
		adminUserId: 'admin'
	});
	const metadata = (await send('GET', `${dataset}/admin`)) as Record<string, unknown>;
	const task = {
		classIds: ['robot'],
		instructions: { title: 'Robots', exampleText: '', exampleImages: [] },
		skeleton: null,
		review: { workflow: 'none', allowReviewerCorrections: false },
		prelabelConfigIds: [],
		enabled: true
	};
	const keypoints =
		id === discoveryDataset
			? [{ name: 'head', required: true }]
			: [
					{ name: 'left_hand', required: false },
					{ name: 'head', required: true }
				];
	const skeleton = {
		keypoints,
		edges: keypoints.length > 1 ? [{ from: 'left_hand', to: 'head' }] : [],
		allowHidden: true,
		allowAbsent: true
	};
	await send('PUT', `${dataset}/admin`, {
		...metadata,
		labelClasses: [{ classId: 'robot', name: 'Robot', color: '#FF5FD2', description: null }],
		tasks: [
			{ ...task, taskId: 'robot-boxes', name: 'Robot boxes', annotationType: 'bounding_box' },
			{
				...task,
				review: { workflow: 'approval', allowReviewerCorrections: false },
				taskId: 'robot-pose',
				name: 'Robot pose',
				annotationType: 'skeleton',
				skeleton
			}
		]
	});
	const form = new FormData();
	form.append(
		'files',
		new Blob([new Uint8Array(png(800, 600))], { type: 'image/png' }),
		'frame.png'
	);
	await send('POST', `${dataset}/uploads?root=uploads/e2e&ingest=true`, form);
	const images = (await send('GET', `${dataset}/images`)) as {
		items: { image: { imageId: string } }[];
	};
	const now = new Date().toISOString();
	for (const [index, x] of [0.1, 0.6].entries()) {
		await send('POST', `${dataset}/images/${images.items[0]!.image.imageId}/admin/events`, {
			payload: {
				kind: 'annotation_version_created',
				annotation: {
					annotationId: `box_${index + 1}`,
					version: 1,
					taskId: 'robot-boxes',
					classId: 'robot',
					type: 'bounding_box',
					source: { source: 'human' },
					geometry: { type: 'bounding_box', geometry: { x, y: 0.2, width: 0.2, height: 0.5 } },
					authorUserId: 'admin',
					createdAt: now,
					updatedAt: now,
					deleted: false
				},
				previous_version: null,
				reason: null
			}
		});
	}
}

/** The operator's upgrade (docs/operations.md) on the stopped server's dataset. */
export async function upgrade(
	binaries: string,
	datasets: string,
	scratch: string,
	id = upgradedDataset
): Promise<void> {
	const [capture, upgrader] = tools.map((name) => join(binaries, name)) as [string, string];
	for (const tool of [capture, upgrader]) {
		if (!existsSync(tool)) {
			throw new Error(
				`${tool} not found. Run \`cargo build --locked -p labello-storage --bins\` from the repository root.`
			);
		}
	}
	const dataset = join(datasets, id);
	const baseline = join(scratch, id + '-baseline.json');
	const { stdout } = await run(capture, [dataset], { maxBuffer: 64 * 1024 * 1024 });
	await writeFile(baseline, stdout);
	await run(upgrader, ['upgrade', dataset]);
	await run(upgrader, ['activate', dataset, baseline]);
}
