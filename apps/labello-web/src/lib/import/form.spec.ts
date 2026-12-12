import { describe, expect, it } from 'vitest';
import { createLabelloApi, type ApiResult } from '#lib/api/client.js';
import { ImportSession } from './session.svelte.js';
import {
	recordedImportDraft,
	type DraftDiagnostic,
	type ImportDraft,
	type ImportEdit
} from '#lib/api/contract.js';
import { ImportForm, type DraftRoutes } from './form.svelte.js';

const recorded = recordedImportDraft as unknown as {
	detection: ImportForm['detection'] & object;
	draft: ImportDraft;
};

const conflict = {
	ok: false as const,
	failure: {
		kind: 'rejected' as const,
		status: 409,
		envelope: {
			code: 'conflict' as const,
			message: 'import draft changed',
			requestId: 'r',
			fieldErrors: []
		}
	}
};

/** A server stand-in: one revision per check, a hash per outcome. */
function server(
	options: {
		taken?: string;
		hashes?: string[];
		staleCommits?: number;
		diagnostics?: (edit: ImportEdit) => DraftDiagnostic[];
	} = {}
) {
	let revision = 0;
	let staleCommits = options.staleCommits ?? 0;
	const edits: ImportEdit[] = [];
	const commits: { revision: string; acceptedHash: string }[] = [];
	let latest: ImportDraft | null = null;
	const routes: DraftRoutes = {
		dryRun: (_job, edit) => {
			edits.push(edit);
			if ((edit.revision ?? null) !== (latest?.revision ?? null)) return Promise.resolve(conflict);
			if (edit.datasetId === options.taken) {
				return Promise.resolve({
					ok: false,
					failure: {
						kind: 'rejected',
						status: 400,
						envelope: {
							code: 'validation',
							message: 'invalid',
							requestId: 'r',
							fieldErrors: [{ path: 'datasetId', code: 'destination_exists', params: {} }]
						}
					}
				} satisfies ApiResult<ImportDraft>);
			}
			revision += 1;
			latest = {
				...recorded.draft,
				diagnostics: options.diagnostics?.(edit) ?? [],
				profile: edit.profile ?? 'unknown',
				source: edit.source,
				mappings: edit.mappings ?? recorded.draft.mappings,
				revision: `rev-${revision}`,
				acceptedHash: options.hashes?.[revision - 1] ?? 'hash-a',
				datasetId: edit.datasetId ?? '',
				name: edit.name ?? ''
			};
			return Promise.resolve({ ok: true, value: latest });
		},
		draft: () => Promise.resolve(latest ? { ok: true, value: latest } : conflict),
		commit: (_job, body) => {
			commits.push(body);
			if (staleCommits > 0) {
				staleCommits -= 1;
				// Someone checked again in another tab.
				revision += 1;
				latest = { ...latest!, revision: `rev-${revision}` };
				return Promise.resolve(conflict);
			}
			return Promise.resolve({
				ok: true,
				value: {
					...body,
					datasetId: latest!.datasetId,
					jobId: 'job',
					recovered: false
				}
			});
		}
	};
	return { routes, edits, commits };
}

function ready(form: ImportForm) {
	form.detect(recorded.detection);
	form.groundTruth = true;
	form.sourceReady = true;
}

describe('ImportForm', () => {
	it('fills fields from detection and keeps the ID following the name until edited', () => {
		const form = new ImportForm('job', server().routes, 'german-open');
		form.detect(recorded.detection);
		expect(form.name).toBe('Imported');
		expect(form.datasetId).toBe('imported');
		expect(form.profile).toBe('ultralytics_yolo_detect_v1');
		expect(form.selectedSplits).toEqual(['train']);
		expect(form.provenance).toBe('Browser folder “german-open”');
		form.setName('German Open 2026');
		expect(form.datasetId).toBe('german-open-2026');
		form.setDatasetId('go26');
		form.setName('Other');
		expect(form.datasetId).toBe('go26');
	});

	it('defers a detected ID while the field has focus and fills it on blur if untouched', () => {
		const form = new ImportForm('job', server().routes, 'frames');
		form.setEditingId(true);
		form.detect(recorded.detection);
		expect(form.datasetId).toBe('');
		form.setEditingId(false);
		expect(form.datasetId).toBe('imported');
	});

	it('keeps a name typed during the upload, with the ID following it', () => {
		const form = new ImportForm('job', server().routes, 'p');
		form.setName('Pitch frames');
		form.detect(recorded.detection);
		expect(form.name).toBe('Pitch frames');
		expect(form.datasetId).toBe('pitch-frames');
	});

	it('asks for the ground-truth attestation and exhaustive labels for final authority', () => {
		const form = new ImportForm('job', server().routes, 'f');
		form.detect(recorded.detection);
		expect(form.problems).toContain('notGroundTruth');
		form.groundTruth = true;
		form.authority = 'final';
		expect(form.problems).toEqual(['finalNeedsExhaustive']);
		form.exhaustive = true;
		expect(form.problems).toEqual([]);
	});

	it('builds one YOLO descriptor for the chosen splits and sends the latest revision', async () => {
		const fake = server();
		const form = new ImportForm('job', fake.routes, 'f');
		ready(form);
		expect(await form.check()).toBe(true);
		form.setName('Renamed');
		expect(await form.check()).toBe(true);
		expect(fake.edits.map((edit) => edit.revision)).toEqual([null, 'rev-1']);
		expect(fake.edits[0]?.source.descriptors).toEqual([
			{ descriptorFileId: 'file_1', kind: 'yolo_dataset', release: 'default', split: 'train' }
		]);
		expect(fake.edits[0]?.mappings).toBeNull();
		expect(fake.edits[1]?.mappings?.categoryMappings[0]?.className).toBe('Person');
	});

	it('marks a taken ID on the field and blocks Import', async () => {
		const fake = server({ taken: 'imported' });
		const form = new ImportForm('job', fake.routes, 'f');
		ready(form);
		expect(await form.check()).toBe(false);
		expect(form.problems).toContain('idTaken');
		expect(form.blockedBy).toBe('settings');
		form.setDatasetId('imported-2');
		expect(form.problems).not.toContain('idTaken');
		expect(await form.check()).toBe(true);
	});

	it('waits for the upload, then imports once', async () => {
		const fake = server();
		const form = new ImportForm('job', fake.routes, 'f');
		form.detect(recorded.detection);
		form.groundTruth = true;
		await form.submit();
		expect(form.commitState).toBe('waiting');
		expect(fake.commits).toHaveLength(0);
		form.sourceReady = true;
		await form.settle();
		expect(form.commitState).toBe('published');
		expect(fake.commits).toEqual([{ revision: 'rev-1', acceptedHash: 'hash-a' }]);
	});

	it('re-checks a stale import silently when the outcome is the same', async () => {
		const fake = server({ staleCommits: 1, hashes: ['hash-a', 'hash-a'] });
		const form = new ImportForm('job', fake.routes, 'f');
		ready(form);
		await form.submit();
		expect(form.commitState).toBe('published');
		expect(fake.commits.map((commit) => commit.revision)).toEqual(['rev-1', 'rev-3']);
	});

	it.each(['commit', 'draft', 'recheck'] as const)(
		'closing during %s stops the stale submission sequence',
		async (boundary) => {
			const { routes } = server({ staleCommits: 1 });
			const client = createLabelloApi({ baseUrl: 'http://127.0.0.1/api' });
			let reached!: () => void;
			let release!: () => void;
			const atBoundary = new Promise<void>((resolve) => (reached = resolve));
			const held = new Promise<void>((resolve) => (release = resolve));
			const calls: string[] = [];
			async function deliver<T>(step: string, answer: Promise<T>) {
				calls.push(step);
				if (step === boundary) {
					reached();
					await held;
				}
				return answer;
			}
			const session = ImportSession.of(
				{
					jobs: client.jobs,
					imports: {
						...client.imports,
						dryRun: (id, edit) =>
							deliver(calls.length ? 'recheck' : 'initial', routes.dryRun(id, edit)),
						draft: (id) => deliver('draft', routes.draft(id)),
						commit: (id, request) => deliver('commit', routes.commit(id, request))
					}
				},
				'owner',
				`closing-${boundary}`
			);
			const form = session.form;
			ready(form);
			form.provenance = 'Synthetic labels';
			const submitted = form.submit();
			await atBoundary;
			const sentBeforeClose = [...calls];
			session.close();
			release();
			await submitted;
			session.end();
			expect(calls).toEqual(sentBeforeClose);
		}
	);

	it('keeps the in-flight guard after an edit and asks again for the new settings', async () => {
		const { routes, commits, edits } = server({ staleCommits: 1 });
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		const form = new ImportForm(
			'job',
			{
				...routes,
				commit: async (id, body) => {
					const answer = routes.commit(id, body);
					await held;
					return answer;
				}
			},
			'f'
		);
		ready(form);
		const first = form.submit();
		await expect.poll(() => commits.length).toBe(1);
		form.setDatasetId('second-choice');
		form.withdraw();
		expect(form.commitState).toBe('committing');
		await form.submit();
		release();
		await first;
		expect(form.commitState).toBe('changed');
		expect(commits).toHaveLength(1);
		expect(edits).toHaveLength(1);
	});

	it('stops a stale submission when the saved draft cannot be recovered', async () => {
		const fake = server({ staleCommits: 1 });
		fake.routes.draft = () => Promise.resolve(conflict);
		const form = new ImportForm('job', fake.routes, 'f');
		ready(form);
		await form.submit();
		expect(form.commitState).toBe('failed');
		expect(form.current).toBe(false);
		expect(form.pending).toBe(false);
		expect(fake.commits).toHaveLength(1);
		expect(fake.edits).toHaveLength(1);
	});

	it('asks again when the re-check changes the outcome', async () => {
		const fake = server({ staleCommits: 1, hashes: ['hash-a', 'unused', 'hash-b'] });
		const form = new ImportForm('job', fake.routes, 'f');
		ready(form);
		await form.submit();
		expect(form.commitState).toBe('changed');
		expect(fake.commits).toHaveLength(1);
	});

	it('binds consent to the choice and count it was given for', async () => {
		let count = 7;
		const fake = server({
			diagnostics: (edit) => [
				{
					...recorded.draft.diagnostics[0]!,
					count,
					blocking: false,
					acknowledged: !!edit.mappings?.acknowledgements?.length
				}
			]
		});
		const form = new ImportForm('job', fake.routes, 'f');
		ready(form);
		form.choose('yoloMissingLabels', 'incomplete');
		await form.check();
		const finding = () => form.draft!.diagnostics[0]!;
		form.acknowledge(finding(), true);
		await form.check();
		expect(form.blockedBy).toBeNull();

		form.choose('yoloMissingLabels', 'missing_is_background');
		expect(form.accepted(finding())).toBe(false);
		await form.check();
		expect(form.blockedBy).toBe('findings');
		expect(fake.edits.at(-1)?.mappings?.acknowledgements).toEqual([]);

		// The same choice with another count is another consequence.
		form.acknowledge(finding(), true);
		await form.check();
		expect(form.blockedBy).toBeNull();
		count = 9;
		form.setName('Other');
		await form.check();
		expect(form.accepted(finding())).toBe(false);
		expect(form.blockedBy).toBe('findings');
		await form.submit();
		expect(fake.commits).toHaveLength(0);

		// A reload restores only consent that still matches.
		const reloaded = new ImportForm('job', fake.routes, 'f');
		reloaded.adopt({
			...form.draft!,
			diagnostics: [{ ...finding(), count: 11, acknowledged: true }]
		});
		expect(reloaded.accepted(reloaded.draft!.diagnostics[0]!)).toBe(false);
	});

	it('revokes an acknowledgement when a placement changes during its dry run', async () => {
		const fake = server({
			diagnostics: () => [{ ...recorded.draft.diagnostics[0]!, blocking: false }]
		});
		const form = new ImportForm('job', fake.routes, 'f');
		ready(form);
		const pose = (x: number) =>
			form.editClass('0', { keypoints: 'template', points: [{ name: 'nose', x, y: 0.5 }] });
		pose(0.25);
		await form.check();
		const finding = form.draft!.diagnostics[0]!;
		form.acknowledge(finding, true);
		const pending = form.check();
		pose(0.875);
		expect(form.accepted(finding)).toBe(false);
		form.acknowledge(finding, true);
		await pending;
		expect(form.accepted(finding)).toBe(false);
		expect(fake.edits.at(-1)?.mappings?.acknowledgements).toEqual([]);
		form.acknowledge(form.draft!.diagnostics[0]!, true);
		await form.check();
		expect(form.accepted(finding)).toBe(true);
	});
	it('clears what was said about the labels when other labels are chosen', () => {
		const form = new ImportForm('job', server().routes, 'f');
		form.detect({
			...recorded.detection,
			descriptors: [
				...recorded.detection.descriptors,
				{ fileId: 'file_2', profile: 'ultralytics_yolo_detect_v1', splits: ['train'] }
			]
		});
		form.groundTruth = true;
		form.exhaustive = true;
		expect(form.edit()?.source.descriptors.map((entry) => entry.descriptorFileId)).toEqual([
			'file_1'
		]);
		form.chooseDescriptor('file_2', true);
		expect(form.edit()?.source.descriptors.map((entry) => entry.descriptorFileId)).toEqual([
			'file_2'
		]);
		expect([form.groundTruth, form.exhaustive]).toEqual([false, false]);
	});

	it('names the image folder of each COCO descriptor', () => {
		const form = new ImportForm('job', server().routes, 'f');
		form.files = [
			{ fileId: 'd1', path: 'annotations/instances_train2017.json', image: false },
			{ fileId: 'd2', path: 'annotations/instances_val2017.json', image: false },
			{ fileId: 'i1', path: 'train2017/1.jpg', image: true },
			{ fileId: 'i2', path: 'other/1.jpg', image: true }
		];
		form.detect({
			...recorded.detection,
			descriptors: [
				{ fileId: 'd1', profile: 'coco_instances_gt_v1', splits: ['train2017'] },
				{ fileId: 'd2', profile: 'coco_instances_gt_v1', splits: ['val2017'] }
			]
		});
		expect(form.edit()?.source.descriptors[0]?.imageRootFileId).toBe('i1');
		expect(form.problems).toContain('noImageFolder');
		form.chooseImageRoot('d2', 'i2');
		expect(form.problems).not.toContain('noImageFolder');
	});

	it('shows a refused class on its row, and stops checking until something changes', async () => {
		const fake = server();
		const form = new ImportForm('job', fake.routes, 'f');
		ready(form);
		await form.check();
		const refusing: DraftRoutes['dryRun'] = () =>
			Promise.resolve({
				ok: false,
				failure: {
					kind: 'rejected',
					status: 400,
					envelope: {
						code: 'validation',
						message: 'invalid',
						requestId: 'r',
						fieldErrors: [
							{ path: 'mappings.categoryMappings[0].className', code: 'invalidValue', params: {} }
						]
					}
				}
			});
		const accepting = { ...fake.routes };
		fake.routes.dryRun = refusing;
		form.editClass('0', { className: '' });
		expect(form.pending).toBe(true);
		await form.check();
		expect(form.pending).toBe(false);
		expect(form.blockedBy).toBe('settings');
		expect(form.classRefusal('0')).toEqual({ field: 'className', code: 'invalidValue' });
		Object.assign(fake.routes, accepting);
		form.editClass('0', { className: 'Player' });
		expect(form.classRefusal('0')).toBeUndefined();
		expect(await form.check()).toBe(true);
	});

	it('checks the edited settings when the previous request refuses a field', async () => {
		const { routes, edits } = server({ taken: 'taken' });
		const form = new ImportForm('job', routes, 'p');
		ready(form);
		form.setDatasetId('taken');
		const pending = form.check();
		form.setDatasetId('available');
		expect(await pending).toBe(true);
		expect(edits.map((edit) => edit.datasetId)).toEqual(['taken', 'available']);
		expect(form.idTaken).toBe(false);
		expect(form.refusals).toEqual([]);
	});

	it('asks once about a taken ID, and refuses repeated keypoint names before the server does', async () => {
		const { routes, edits } = server({ taken: 'robots' });
		const form = new ImportForm('job', routes, 'p');
		ready(form);
		form.setDatasetId('robots');
		await form.check();
		expect(edits).toHaveLength(1);
		expect(form.pending).toBe(false);
		form.setDatasetId('robots-2');
		expect(form.pending).toBe(true);
		const point = { name: 'foot', x: 0.5, y: 0.5 };
		form.editClass('0', { keypoints: 'template', points: [point, point] });
		expect(form.problems).toContain('repeatedKeypoint');
		expect(form.pending).toBe(false);
	});

	it('does not import when Import is taken back during its check', async () => {
		const { routes, commits } = server();
		let release = () => {};
		const held = new Promise<void>((resolve) => (release = resolve));
		const form = new ImportForm(
			'job',
			{
				...routes,
				dryRun: async (job, edit) => {
					await held;
					return routes.dryRun(job, edit);
				}
			},
			'p'
		);
		ready(form);
		const submitted = form.submit();
		form.withdraw();
		release();
		await submitted;
		expect(commits).toEqual([]);
		expect(form.commitState).toBe('idle');
	});

	it('takes a waiting Import back when the settings are edited', async () => {
		const fake = server();
		const form = new ImportForm('job', fake.routes, 'f');
		form.detect(recorded.detection);
		form.groundTruth = true;
		await form.submit();
		form.withdraw();
		form.sourceReady = true;
		await form.settle();
		expect(fake.commits).toHaveLength(0);
	});
});
