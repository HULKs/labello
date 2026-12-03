import { describe, expect, it } from 'vitest';
import type { ApiResult } from '#lib/api/client.js';
import { recordedImportDraft, type ImportDraft, type ImportEdit } from '#lib/api/contract.js';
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
function server(options: { taken?: string; hashes?: string[]; staleCommits?: number } = {}) {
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
				diagnostics: [],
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

	it('asks again when the re-check changes the outcome', async () => {
		const fake = server({ staleCommits: 1, hashes: ['hash-a', 'unused', 'hash-b'] });
		const form = new ImportForm('job', fake.routes, 'f');
		ready(form);
		await form.submit();
		expect(form.commitState).toBe('changed');
		expect(fake.commits).toHaveLength(1);
	});
});
