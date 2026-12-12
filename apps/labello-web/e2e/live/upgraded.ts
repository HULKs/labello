import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { liveApiPort, liveWebPort } from './ports';
import { png } from './seed';

const run = promisify(execFile);

/** A dataset on the v4 storage version, which stores Not present answers and conversions. */
export const upgradedDataset = 'e2e-upgraded';
export const takeoverDataset = 'e2e-legacy-takeover';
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
	async function send(
		method: string,
		path: string,
		body?: unknown,
		headers = {}
	): Promise<unknown> {
		const form = body instanceof FormData;
		const response = await fetch(`${api}${path}`, {
			method,
			headers: {
				cookie,
				...headers,
				origin: `http://127.0.0.1:${liveWebPort}`,
				'x-csrf-token': csrfToken,
				...(body && !form ? { 'content-type': 'application/json' } : {})
			},
			body: form ? body : body ? JSON.stringify(body) : undefined
		});
		if (!response.ok) throw new Error(`Fixture ${method} request answered ${response.status}`);
		const text = await response.text();
		return text ? (JSON.parse(text) as unknown) : null;
	}

	if (id === upgradedDataset) {
		// Stop this server with an import ready for its owner to configure.
		const job = (await send(
			'POST',
			'/jobs/import',
			{
				folderName: 'training',
				datasetId: 'restart-fixture',
				source: {
					transport: 'server_directory',
					importRootId: 'fixtures',
					relativePath: 'training'
				}
			},
			{ 'idempotency-key': crypto.randomUUID() }
		)) as { id: string };
		process.env.LABELLO_E2E_RESTART_IMPORT = job.id;
	}

	const dataset = `/datasets/${id}`;
	await send('POST', '/datasets', {
		datasetId: id,
		name: id === upgradedDataset ? 'Upgraded' : 'Discovery fixture',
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
			? [{ name: 'head', required: false }]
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
			},
			{
				...task,
				taskId: 'legacy-review',
				name: 'Historical review',
				annotationType: 'bounding_box',
				review: { workflow: 'approval', allowReviewerCorrections: false }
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
	const imageId = images.items[0]!.image.imageId;
	if (id === takeoverDataset) {
		const claim = (await send('POST', dataset + '/work-items/claim', {
			selection: { taskId: 'robot-boxes', kind: 'annotation', variant: 'objects' }
		})) as { assignmentId: string };
		process.env.LABELLO_E2E_LEGACY_CLAIM = claim.assignmentId;
		return;
	}
	// Capture a finished, exportable selection alongside the pending review.
	const finished = (await send('POST', `${dataset}/images/next`, {
		taskId: 'robot-boxes',
		kind: 'annotation'
	})) as { assignmentId: string; imageId: string };
	await send('POST', `${dataset}/assignments/complete`, {
		assignmentId: finished.assignmentId,
		imageId,
		taskId: 'robot-boxes',
		kind: 'annotation'
	});
	if (id !== upgradedDataset) return;
	const selection = { taskId: 'robot-boxes', classId: 'robot' };
	const eligible = (await send('POST', `${dataset}/exports/dry-run`, {
		options: {
			profile: 'ultralytics_yolo_detect_v1',
			classes: [selection],
			fallbackSplit: 'train'
		}
	})) as { includedImages: number; objects: number };
	if (eligible.includedImages !== 1 || eligible.objects !== 2)
		throw new Error('Expected the two finished v3 boxes to qualify for export.');
	const ranks = (await send(
		'GET',
		`/statistics/rankings?datasetId=${upgradedDataset}&metric=score`
	)) as {
		data: { rows: Array<{ numerator: number }> } | null;
	};
	if (!ranks.data?.rows.some((row) => Number(row.numerator) > 0))
		throw new Error('Expected credited v3 work before capturing the score baseline.');

	await send('POST', `${dataset}/images/${imageId}/admin/events`, {
		payload: {
			kind: 'task_state_changed',
			task_state: {
				taskId: 'legacy-review',
				status: 'submitted',
				outcome: null,
				assignedTo: null,
				completedBy: 'fixture-annotator',
				completedAt: now,
				updatedAt: now
			}
		}
	});
	const legacy = (await send('POST', `${dataset}/images/next`, {
		taskId: 'legacy-review',
		kind: 'review'
	})) as { imageId?: string } | null;
	if (legacy?.imageId !== imageId) throw new Error('Legacy review was not active at cutover.');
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
	const { stdout } = await run(process.env.LABELLO_E2E_BASELINE_CAPTURE ?? capture, [dataset], {
		maxBuffer: 64 * 1024 * 1024
	});
	await writeFile(baseline, stdout);
	const before = join(scratch, id + '-before-upgrade');
	await cp(datasets, before, { recursive: true });
	await run(upgrader, ['upgrade', dataset]);
	// Verification may write scoring windows. Activate only the untouched candidate.
	const rehearsal = join(scratch, id + '-rehearsal');
	await cp(datasets, rehearsal, { recursive: true });
	await run(upgrader, ['verify', join(before, id), join(rehearsal, id)]);
	await run(upgrader, ['activate', dataset, baseline]);
}
