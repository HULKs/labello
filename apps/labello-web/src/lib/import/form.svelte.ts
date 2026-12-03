import type { ApiFailure, ApiResult } from '#lib/api/client.js';
import type {
	DraftDiagnostic,
	ImportAuthority,
	ImportCompatibilityPolicies,
	ImportDescriptorKind,
	ImportDetection,
	ImportDraft,
	ImportEdit,
	ImportPlanRequest,
	ImportProfile,
	PublishedImport,
	PublishImport
} from '#lib/api/contract.js';
import { datasetIdProblem, slugify } from './folder.js';

/** The draft routes the form uses, as in `LabelloApi['imports']`. */
export interface DraftRoutes {
	dryRun(jobId: string, edit: ImportEdit): Promise<ApiResult<ImportDraft>>;
	draft(jobId: string): Promise<ApiResult<ImportDraft>>;
	commit(jobId: string, body: PublishImport): Promise<ApiResult<PublishedImport>>;
}

export type FormProblem =
	| 'nameMissing'
	| 'idMissing'
	| 'idUnsafe'
	| 'idTooLong'
	| 'idTaken'
	| 'notGroundTruth'
	| 'finalNeedsExhaustive'
	| 'noSplit'
	| 'provenanceMissing';

export type CommitState =
	| 'idle'
	/** Import was chosen; it runs once the upload and the check finish. */
	| 'waiting'
	| 'committing'
	/** A newer check gave a different result: the user decides again. */
	| 'changed'
	| 'failed'
	| 'published';

export interface CategoryEdit {
	className?: string;
	color?: string;
	selected?: boolean;
}

const descriptorKind: Record<string, ImportDescriptorKind> = {
	ultralytics_yolo_detect_v1: 'yolo_dataset',
	ultralytics_yolo_pose_v1: 'yolo_dataset',
	coco_instances_gt_v1: 'coco_instances',
	coco_keypoints_gt_v1: 'coco_keypoints'
};

export const importProfiles = Object.keys(descriptorKind) as ImportProfile[];

const unique = <T>(values: readonly T[]): T[] =>
	values.filter((value, index) => values.indexOf(value) === index);

const isYolo = (profile: ImportProfile) => profile.startsWith('ultralytics_yolo');

/** A stale draft revision: someone or something checked the import again (docs/api.md). */
export function staleDraft(failure: ApiFailure): boolean {
	return failure.kind === 'rejected' && failure.status === 409;
}

function fieldCode(failure: ApiFailure, path: string): string | undefined {
	if (failure.kind !== 'rejected') return undefined;
	return failure.envelope.fieldErrors.find((field) => field.path === path)?.code;
}

/**
 * One import's settings and its live check (decision U1): every change runs a
 * new dry run with the latest revision, answers that no longer match the
 * settings are dropped, and the single Import action commits only a draft
 * whose check matches what is on screen. A stale commit re-checks silently
 * and asks again only when the outcome changed.
 */
export class ImportForm {
	detection = $state<ImportDetection | null>(null);
	name = $state('');
	datasetId = $state('');
	#idEdited = $state(false);
	profile = $state<ImportProfile>('unknown');
	splits = $state<string[]>([]);
	selectedSplits = $state<string[]>([]);
	authority = $state<ImportAuthority>('needsReview');
	exhaustive = $state(false);
	groundTruth = $state(false);
	provenance = $state('');
	categoryEdits = $state<Record<string, CategoryEdit>>({});
	compatibility = $state<ImportCompatibilityPolicies>({});
	acknowledged = $state<Record<string, boolean>>({});

	draft = $state<ImportDraft | null>(null);
	/** The settings key the current draft was checked with. */
	checkedKey = $state<string | null>(null);
	checking = $state(false);
	checkFailure = $state<ApiFailure | null>(null);
	idTaken = $state(false);
	commitState = $state<CommitState>('idle');
	commitFailure = $state<ApiFailure | null>(null);
	published = $state<PublishedImport | null>(null);
	/** Whether the upload has finished, so a check can seal the source. */
	sourceReady = $state(false);

	constructor(
		readonly jobId: string,
		private readonly routes: DraftRoutes,
		folderName: string
	) {
		this.provenance = folderName ? `Browser folder “${folderName}”` : '';
	}

	/** Detection fills every field the user hasn't changed. */
	detect(detection: ImportDetection): void {
		this.detection = detection;
		// A name typed during the upload wins, and the ID keeps following it.
		const typed = !!this.name.trim();
		if (!typed) this.name = detection.suggestedName;
		if (!this.#idEdited)
			this.datasetId = typed
				? slugify(this.name)
				: detection.suggestedDatasetId || slugify(this.name);
		const profiles = unique(detection.descriptors.map((entry) => entry.profile)).filter(
			(profile) => profile in descriptorKind
		);
		if (this.profile === 'unknown' || !profiles.includes(this.profile)) {
			this.profile = profiles[0] ?? 'unknown';
		}
		this.#refreshSplits();
	}

	/** A saved draft (after a reload) restores the settings it was checked with. */
	adopt(draft: ImportDraft): void {
		this.draft = draft;
		this.name = draft.name;
		this.datasetId = draft.datasetId;
		this.#idEdited = true;
		if (draft.profile !== 'unknown') this.profile = draft.profile;
		this.authority = draft.authority;
		this.exhaustive = draft.attestations.exhaustive;
		this.groundTruth = draft.attestations.groundTruth;
		this.provenance = draft.attestations.provenance;
		if (draft.source) this.selectedSplits = [...draft.source.selectedSplits];
		this.compatibility = { ...(draft.mappings.compatibility ?? {}) };
		this.acknowledged = Object.fromEntries(
			draft.diagnostics.filter((entry) => entry.acknowledged).map((entry) => [entry.id, true])
		);
		this.checkedKey = this.key;
	}

	setName(name: string): void {
		this.name = name;
		if (!this.#idEdited) this.datasetId = slugify(name);
	}

	setDatasetId(id: string): void {
		this.datasetId = id;
		this.#idEdited = true;
		this.idTaken = false;
	}

	setProfile(profile: ImportProfile): void {
		this.profile = profile;
		this.#refreshSplits();
	}

	editCategory(key: string, edit: CategoryEdit): void {
		this.categoryEdits = { ...this.categoryEdits, [key]: { ...this.categoryEdits[key], ...edit } };
	}

	choose(field: keyof ImportCompatibilityPolicies, choice: string): void {
		this.compatibility = { ...this.compatibility, [field]: choice };
	}

	acknowledge(id: string, value: boolean): void {
		this.acknowledged = { ...this.acknowledged, [id]: value };
	}

	#refreshSplits() {
		const descriptors = this.#descriptors();
		this.splits = unique(descriptors.flatMap((entry) => entry.splits));
		const kept = this.selectedSplits.filter((split) => this.splits.includes(split));
		this.selectedSplits = kept.length ? kept : [...this.splits];
	}

	#descriptors() {
		return (this.detection?.descriptors ?? []).filter((entry) => entry.profile === this.profile);
	}

	/** Problems the user can fix before the server is asked, in field order. */
	get problems(): FormProblem[] {
		const problems: FormProblem[] = [];
		if (!this.name.trim()) problems.push('nameMissing');
		const id = datasetIdProblem(this.datasetId.trim());
		if (id === 'empty') problems.push('idMissing');
		if (id === 'unsafe') problems.push('idUnsafe');
		if (id === 'tooLong') problems.push('idTooLong');
		if (this.idTaken) problems.push('idTaken');
		if (isYolo(this.profile) && !this.selectedSplits.length) problems.push('noSplit');
		if (!this.groundTruth) problems.push('notGroundTruth');
		if (this.authority === 'final' && !this.exhaustive) problems.push('finalNeedsExhaustive');
		if (!this.provenance.trim()) problems.push('provenanceMissing');
		return problems;
	}

	/** Everything the user chose, so a change starts a new check. */
	get key(): string {
		return JSON.stringify([
			this.name.trim(),
			this.datasetId.trim(),
			this.profile,
			this.selectedSplits,
			this.authority,
			this.exhaustive,
			this.groundTruth,
			this.provenance.trim(),
			this.categoryEdits,
			this.compatibility,
			this.acknowledged
		]);
	}

	/** Whether the check can run: the source is uploaded and the settings make sense. */
	get checkable(): boolean {
		const blocking = this.problems.filter((problem) => problem !== 'idTaken');
		return this.sourceReady && !!this.#descriptors().length && !blocking.length;
	}

	get current(): boolean {
		return !!this.draft && this.checkedKey === this.key && !this.checking;
	}

	/** Findings the server says block the import, for the current check. */
	get blockers(): DraftDiagnostic[] {
		return this.current ? (this.draft?.diagnostics ?? []).filter((entry) => entry.blocking) : [];
	}

	edit(): ImportEdit | null {
		const descriptors = this.#descriptors();
		if (!descriptors.length) return null;
		const kind = descriptorKind[this.profile]!;
		const yolo = isYolo(this.profile);
		const selected = yolo
			? this.selectedSplits
			: unique(descriptors.map((entry) => entry.splits[0] ?? 'train'));
		const draft = this.draft;
		const compatibility = Object.keys(this.compatibility).length ? this.compatibility : null;
		let mappings: ImportPlanRequest | null = null;
		if (draft && draft.profile === this.profile) {
			mappings = {
				...draft.mappings,
				categoryMappings: draft.mappings.categoryMappings.map((row) => ({
					...row,
					...this.categoryEdits[row.sourceCategoryKey]
				})),
				compatibility: { ...draft.mappings.compatibility, ...this.compatibility },
				acknowledgements: draft.diagnostics
					.filter((entry) => entry.requiresAcknowledgement && this.acknowledged[entry.id])
					.map((entry) => ({
						diagnosticCode: entry.id,
						affectedCount: entry.count,
						acknowledged: true,
						policy: String(
							(entry.option &&
								(this.compatibility[entry.option.field] ??
									draft.mappings.compatibility?.[entry.option.field])) ??
								''
						)
					}))
			};
		}
		return {
			revision: draft?.revision ?? null,
			profile: this.profile,
			name: this.name.trim(),
			datasetId: this.datasetId.trim(),
			authority: this.authority,
			attestations: {
				groundTruth: this.groundTruth,
				exhaustive: this.exhaustive,
				coverageScope: [],
				provenance: this.provenance.trim()
			},
			source: {
				sourceNamespace: 'source',
				selectedSplits: selected,
				descriptors: (yolo ? descriptors.slice(0, 1) : descriptors).map((entry) => ({
					descriptorFileId: entry.fileId,
					kind,
					release: 'default',
					split: yolo ? (selected[0] ?? 'train') : (entry.splits[0] ?? 'train')
				}))
			},
			compatibility,
			mappings
		};
	}

	/**
	 * Check the current settings, one request at a time, until the draft matches
	 * them. Returns whether the draft on screen is current.
	 */
	async check(): Promise<boolean> {
		if (this.checking) return false;
		this.checking = true;
		try {
			for (let round = 0; round < 4 && this.checkable && this.checkedKey !== this.key; round += 1) {
				const key = this.key;
				const edit = this.edit();
				if (!edit) break;
				const answer = await this.routes.dryRun(this.jobId, edit);
				if (answer.ok) {
					this.draft = answer.value;
					this.checkedKey = key;
					this.checkFailure = null;
					this.idTaken = false;
					continue;
				}
				if (staleDraft(answer.failure)) {
					// Another check moved the revision on: read it and check again.
					const latest = await this.routes.draft(this.jobId);
					if (!latest.ok) return this.#checkFailed(answer.failure);
					this.draft = latest.value;
					this.checkedKey = null;
					continue;
				}
				if (fieldCode(answer.failure, 'datasetId')?.startsWith('destination_')) {
					this.idTaken = true;
					this.checkedKey = null;
					this.checkFailure = null;
					return false;
				}
				return this.#checkFailed(answer.failure);
			}
		} finally {
			this.checking = false;
		}
		return this.current;
	}

	#checkFailed(failure: ApiFailure): false {
		this.checkFailure = failure;
		this.checkedKey = null;
		return false;
	}

	/** Why Import can't run right now, or null. */
	get blockedBy(): 'settings' | 'findings' | 'checking' | 'upload' | 'unchecked' | null {
		if (this.problems.length) return 'settings';
		if (!this.sourceReady) return 'upload';
		if (this.checking || (this.checkable && this.checkedKey !== this.key)) return 'checking';
		if (!this.current) return 'unchecked';
		if (this.blockers.length || !this.draft?.acceptedHash) return 'findings';
		return null;
	}

	/** The single Import action. Waits for the upload and check, then commits once. */
	async submit(): Promise<void> {
		if (this.commitState === 'committing' || this.commitState === 'published') return;
		this.commitFailure = null;
		this.commitState = 'waiting';
		await this.settle();
	}

	/** Called whenever the upload or a check finishes: carries a waiting Import forward. */
	async settle(): Promise<void> {
		if (this.commitState !== 'waiting') return;
		if (this.problems.length) {
			this.commitState = 'idle';
			return;
		}
		if (!this.sourceReady) return;
		if (!(await this.check())) {
			if (!this.checking && this.commitState === 'waiting') this.commitState = 'idle';
			return;
		}
		if (this.blockers.length || !this.draft?.acceptedHash) {
			this.commitState = 'idle';
			return;
		}
		await this.#commit();
	}

	async #commit(): Promise<void> {
		this.commitState = 'committing';
		for (let attempt = 0; attempt < 2; attempt += 1) {
			const draft = this.draft!;
			const answer = await this.routes.commit(this.jobId, {
				revision: draft.revision,
				acceptedHash: draft.acceptedHash!
			});
			if (answer.ok) {
				this.published = answer.value;
				this.commitState = 'published';
				return;
			}
			if (!staleDraft(answer.failure)) {
				this.commitFailure = answer.failure;
				this.commitState = 'failed';
				return;
			}
			// Stale: check again without asking. Only a different outcome needs the user.
			const before = draft.acceptedHash;
			const latest = await this.routes.draft(this.jobId);
			if (latest.ok) this.draft = latest.value;
			this.checkedKey = null;
			if (!(await this.check()) || this.draft?.acceptedHash !== before) {
				this.commitState = 'changed';
				return;
			}
		}
		this.commitState = 'changed';
	}
}
