import type { ApiFailure, ApiResult } from '#lib/api/client.js';
import type {
	DraftDiagnostic,
	FieldError,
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
import { buildMappings, mappingIssues, editsOf, repeatedPoint, type ClassEdit } from './mapping.js';
import type { SourceFile } from './record.js';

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
	| 'mappingInvalid'
	| 'repeatedKeypoint'
	| 'noImageFolder'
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

const descriptorKind: Record<string, ImportDescriptorKind> = {
	ultralytics_yolo_detect_v1: 'yolo_dataset',
	ultralytics_yolo_pose_v1: 'yolo_dataset',
	coco_instances_gt_v1: 'coco_instances',
	coco_keypoints_gt_v1: 'coco_keypoints'
};

export const importProfiles = Object.keys(descriptorKind) as ImportProfile[];

const unique = <T>(values: readonly T[]): T[] =>
	values.filter((value, index) => values.indexOf(value) === index);

const folderOf = (path: string) => path.split('/').slice(0, -1).join('/');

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
	#editingId = false;
	profile = $state<ImportProfile>('unknown');
	splits = $state<string[]>([]);
	selectedSplits = $state<string[]>([]);
	authority = $state<ImportAuthority>('needsReview');
	exhaustive = $state(false);
	groundTruth = $state(false);
	provenance = $state('');
	classes = $state<Record<string, ClassEdit>>({});
	compatibility = $state<ImportCompatibilityPolicies>({});
	/** Descriptors to import: one for YOLO, any number for COCO. */
	chosenDescriptors = $state<string[]>([]);
	/** For a COCO descriptor, a file in the folder that holds its images. */
	imageRoots = $state<Record<string, string>>({});
	/** Files of the upload the settings can name; empty when another browser uploaded them. */
	files = $state<SourceFile[]>([]);
	/** Consent by finding, bound to the exact consequence it was given for. */
	#checkedSettings = $state<string | null>(null);
	#consentContext = $state<string | null>(null);
	#consents = $state<Record<string, string>>({});

	draft = $state<ImportDraft | null>(null);
	/** The settings key the current draft was checked with. */
	checkedKey = $state<string | null>(null);
	checking = $state(false);
	checkFailure = $state<ApiFailure | null>(null);
	/** The settings key the last failed check was for, so it isn't repeated unchanged. */
	failedKey = $state<string | null>(null);
	idTaken = $state(false);
	commitState = $state<CommitState>('idle');
	commitFailure = $state<ApiFailure | null>(null);
	published = $state<PublishedImport | null>(null);
	/** Whether the upload has finished, so a check can seal the source. */
	sourceReady = $state(false);

	constructor(
		readonly jobId: string,
		private readonly routes: DraftRoutes,
		folderName: string,
		private readonly lifetime?: AbortSignal
	) {
		this.provenance = folderName ? `Browser folder “${folderName}”` : '';
	}

	/** Detection fills every field the user hasn't changed. */
	detect(detection: ImportDetection): void {
		this.detection = detection;
		// A name typed during the upload wins, and the ID keeps following it.
		const typed = !!this.name.trim();
		if (!typed) this.name = detection.suggestedName;
		// The server's own suggestion is the import's provisional destination.
		if (!this.#idEdited && !this.#editingId) this.datasetId = slugify(this.name);
		const profiles = unique(detection.descriptors.map((entry) => entry.profile)).filter(
			(profile) => profile in descriptorKind
		);
		if (this.profile === 'unknown' || !profiles.includes(this.profile)) {
			this.profile = profiles[0] ?? 'unknown';
		}
		this.#refreshDescriptors();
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
		if (draft.source) {
			this.selectedSplits = [...draft.source.selectedSplits];
			this.chosenDescriptors = draft.source.descriptors.map((entry) => entry.descriptorFileId);
			this.imageRoots = Object.fromEntries(
				draft.source.descriptors.flatMap((entry) =>
					entry.imageRootFileId ? [[entry.descriptorFileId, entry.imageRootFileId]] : []
				)
			);
		}
		this.classes = editsOf(draft);
		this.compatibility = { ...(draft.mappings.compatibility ?? {}) };
		// Consent comes back only for the count and choice it was given for.
		this.#checkedSettings = this.settingsKey;
		this.#consents = {};
		for (const given of draft.mappings.acknowledgements ?? []) {
			const finding = draft.diagnostics.find((entry) => entry.id === given.diagnosticCode);
			if (
				finding &&
				given.acknowledged &&
				given.affectedCount === finding.count &&
				given.policy === this.#policyOf(finding)
			)
				this.acknowledge(finding, true);
		}
		this.checkedKey = this.key;
	}

	setName(name: string): void {
		if (name.trim() !== this.name.trim()) this.#consents = {};
		this.name = name;
		if (!this.#idEdited) this.datasetId = slugify(name);
	}

	// Do not insert a suggestion between the user focusing the field and typing.
	setEditingId(editing: boolean): void {
		this.#editingId = editing;
		if (!editing && !this.#idEdited) this.datasetId = slugify(this.name);
	}

	setDatasetId(id: string): void {
		if (id.trim() !== this.datasetId.trim()) this.#consents = {};
		this.datasetId = id;
		this.#idEdited = true;
		this.idTaken = false;
	}

	setProfile(profile: ImportProfile): void {
		this.profile = profile;
		this.#sourceChanged();
	}

	chooseDescriptor(fileId: string, chosen: boolean): void {
		this.chosenDescriptors = isYolo(this.profile)
			? [fileId]
			: chosen
				? [...this.chosenDescriptors, fileId]
				: this.chosenDescriptors.filter((entry) => entry !== fileId);
		this.#sourceChanged();
	}

	chooseImageRoot(descriptor: string, fileId: string): void {
		this.imageRoots = { ...this.imageRoots, [descriptor]: fileId };
		this.exhaustive = false;
	}

	chooseSplit(split: string, chosen: boolean): void {
		this.selectedSplits = chosen
			? [...this.selectedSplits, split]
			: this.selectedSplits.filter((entry) => entry !== split);
		if (chosen) this.exhaustive = false;
	}

	/** Other labels: what was said about the previous ones, and their classes, no longer applies. */
	#sourceChanged(): void {
		this.classes = {};
		this.groundTruth = false;
		this.exhaustive = false;
		this.#refreshDescriptors();
	}

	editClass(key: string, edit: ClassEdit): void {
		this.#consents = {};
		this.classes = { ...this.classes, [key]: { ...this.classes[key], ...edit } };
		if (edit.selected) this.exhaustive = false;
	}

	choose(field: keyof ImportCompatibilityPolicies, choice: string): void {
		this.compatibility = { ...this.compatibility, [field]: choice };
	}

	/** The choice a finding's consequence follows from. */
	#policyOf(finding: DraftDiagnostic): string {
		const field = finding.option?.field;
		const choice =
			field && (this.compatibility[field] ?? this.draft?.mappings.compatibility?.[field]);
		return choice ? String(choice) : 'accepted';
	}

	#consequence(finding: DraftDiagnostic): string {
		return JSON.stringify([this.#policyOf(finding), finding.count, finding.consequence]);
	}

	/** Whether the user accepted this finding as it is shown now. */
	accepted(finding: DraftDiagnostic): boolean {
		return (
			this.#consentContext === this.#context &&
			this.#consents[finding.id] === this.#consequence(finding)
		);
	}

	get canAcknowledge() {
		return this.#checkedSettings === this.settingsKey;
	}

	// Acknowledging a warning creates a new revision. Bind consent to the checked
	// output definitions and inputs so that receipt alone does not invalidate it.
	#context = $derived.by(() => {
		const m = this.draft && buildMappings(this.draft, this.classes);
		return JSON.stringify([
			this.settingsKey,
			m?.categoryMappings,
			m?.taskMappings,
			m?.skeletonMappings,
			m?.geometryMappings
		]);
	});

	acknowledge(finding: DraftDiagnostic, value: boolean): void {
		if (value && !this.canAcknowledge) return;
		const { [finding.id]: _previous, ...others } =
			this.#consentContext === this.#context ? this.#consents : {};
		this.#consentContext = this.#context;
		this.#consents = value ? { ...others, [finding.id]: this.#consequence(finding) } : others;
	}

	get #accepted(): DraftDiagnostic[] {
		return (this.draft?.diagnostics ?? []).filter(
			(entry) => entry.requiresAcknowledgement && this.accepted(entry)
		);
	}

	#refreshDescriptors() {
		const offered = this.descriptors.map((entry) => entry.fileId);
		const kept = this.chosenDescriptors.filter((id) => offered.includes(id));
		this.chosenDescriptors = kept.length
			? kept
			: isYolo(this.profile)
				? offered.slice(0, 1)
				: offered;
		this.#refreshSplits();
		if (isYolo(this.profile)) return;
		const roots: Record<string, string> = {};
		for (const entry of this.#chosen) {
			const root = this.imageRoots[entry.fileId] ?? this.#likelyRoot(entry.fileId, entry.splits[0]);
			if (root) roots[entry.fileId] = root;
		}
		this.imageRoots = roots;
	}

	/** The image folder named like the descriptor (`instances_train2017.json`), or like its split. */
	#likelyRoot(descriptor: string, split = ''): string | undefined {
		const images = this.imageFolders;
		const file = this.files.find((entry) => entry.fileId === descriptor)?.path ?? '';
		const suffix = file.replace(/^.*[/_]/, '').replace(/\.[^.]*$/, '');
		const named = (part: string) =>
			part ? images.find((entry) => entry.path.split('/').includes(part)) : undefined;
		return (named(suffix) ?? named(split) ?? (images.length === 1 ? images[0] : undefined))?.fileId;
	}

	#refreshSplits() {
		this.splits = unique(this.#chosen.flatMap((entry) => entry.splits));
		const kept = this.selectedSplits.filter((split) => this.splits.includes(split));
		this.selectedSplits = kept.length ? kept : [...this.splits];
	}

	/** Descriptors of the chosen format. */
	get descriptors() {
		return (this.detection?.descriptors ?? []).filter((entry) => entry.profile === this.profile);
	}

	get #chosen() {
		return this.descriptors.filter((entry) => this.chosenDescriptors.includes(entry.fileId));
	}

	/** Folders that hold images, each with one image in it. */
	get imageFolders(): { fileId: string; path: string }[] {
		return this.files
			.filter((entry) => entry.image)
			.map((entry) => ({ fileId: entry.fileId, path: folderOf(entry.path) }));
	}

	/** Some labels are final, for the whole import or for one class. */
	get #anyFinal(): boolean {
		return (
			this.authority === 'final' ||
			Object.values(this.classes).some((entry) => entry.authority === 'final')
		);
	}

	get #repeatedKeypoint(): boolean {
		return Object.values(this.classes).some(
			(entry) =>
				entry.selected !== false &&
				entry.keypoints !== 'direct' &&
				entry.keypoints !== 'omit' &&
				!!repeatedPoint(entry.points ?? [])
		);
	}

	/** Problems the user can fix before the server is asked, in field order. */
	get mappingIssues() {
		return this.draft && this.#sameSource(this.draft)
			? mappingIssues(this.draft, this.classes)
			: {};
	}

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
		if (
			this.detection &&
			!isYolo(this.profile) &&
			this.#chosen.some((entry) => !this.imageRoots[entry.fileId])
		)
			problems.push('noImageFolder');
		if (Object.keys(this.mappingIssues).length) problems.push('mappingInvalid');
		if (this.#repeatedKeypoint) problems.push('repeatedKeypoint');
		if (this.#anyFinal && !this.exhaustive) problems.push('finalNeedsExhaustive');
		if (!this.provenance.trim()) problems.push('provenanceMissing');
		return problems;
	}

	/** Everything the user chose, so a change starts a new check. */
	get settingsKey(): string {
		return JSON.stringify([
			this.name.trim(),
			this.datasetId.trim(),
			this.profile,
			this.selectedSplits,
			this.authority,
			this.exhaustive,
			this.groundTruth,
			this.provenance.trim(),
			this.classes,
			this.compatibility,
			this.chosenDescriptors,
			this.imageRoots
		]);
	}

	get key(): string {
		return JSON.stringify([this.settingsKey, this.#accepted.map((entry) => entry.id)]);
	}

	/** Whether the check can run: the source is uploaded and the settings make sense. */
	get checkable(): boolean {
		const blocking = this.problems.filter((problem) => problem !== 'idTaken');
		return this.sourceReady && !!this.#chosen.length && !blocking.length;
	}

	get current(): boolean {
		return !!this.draft && this.checkedKey === this.key && !this.checking;
	}

	/** A check of the current settings is running or about to. */
	get pending(): boolean {
		return (
			this.checking ||
			(this.checkable && this.checkedKey !== this.key && this.failedKey !== this.key)
		);
	}

	/** Findings that block the import, for the current check: the server's, and any without consent. */
	get blockers(): DraftDiagnostic[] {
		if (!this.current) return [];
		return (this.draft?.diagnostics ?? []).filter(
			(entry) => entry.blocking || (entry.requiresAcknowledgement && !this.accepted(entry))
		);
	}

	/** What the server refused about the settings on screen, by field path. */
	get refusals(): FieldError[] {
		return this.checkFailure?.kind === 'rejected' && this.failedKey === this.key
			? this.checkFailure.envelope.fieldErrors
			: [];
	}

	/** The refusal for one class, as the column it is about. */
	classRefusal(key: string): { field: string; code: string } | undefined {
		const index = (this.draft?.mappings.categoryMappings ?? []).findIndex(
			(row) => row.sourceCategoryKey === key
		);
		const prefix = `mappings.categoryMappings[${index}].`;
		const refusal = this.refusals.find((entry) => entry.path.startsWith(prefix));
		return refusal && { field: refusal.path.slice(prefix.length), code: refusal.code };
	}

	#sameSource(draft: ImportDraft): boolean {
		const before = (draft.source?.descriptors ?? []).map((entry) => entry.descriptorFileId);
		return (
			draft.profile === this.profile &&
			before.length === this.#chosen.length &&
			this.#chosen.every((entry) => before.includes(entry.fileId))
		);
	}

	edit(): ImportEdit | null {
		const descriptors = this.#chosen;
		if (!descriptors.length) return null;
		const kind = descriptorKind[this.profile]!;
		const yolo = isYolo(this.profile);
		const selected = yolo
			? this.selectedSplits
			: unique(descriptors.map((entry) => entry.splits[0] ?? 'train'));
		const draft = this.draft;
		// Classes and workflows belong to the descriptors they were read from.
		const plan = draft && this.#sameSource(draft) ? buildMappings(draft, this.classes) : null;
		const mappings: ImportPlanRequest | null = plan && {
			...plan,
			compatibility: { ...draft!.mappings.compatibility, ...this.compatibility },
			acknowledgements: this.#accepted.map((entry) => ({
				diagnosticCode: entry.id,
				affectedCount: entry.count,
				acknowledged: true,
				policy: this.#policyOf(entry)
			}))
		};
		return {
			revision: draft?.revision ?? null,
			profile: this.profile,
			name: this.name.trim(),
			datasetId: this.datasetId.trim(),
			authority: this.authority,
			classAuthority: mappings
				? Object.fromEntries(
						mappings.categoryMappings.flatMap((row) => {
							const authority = this.classes[row.sourceCategoryKey]?.authority;
							return row.selected && authority ? [[row.sourceCategoryKey, authority]] : [];
						})
					)
				: {},
			attestations: {
				groundTruth: this.groundTruth,
				exhaustive: this.exhaustive,
				coverageScope: [],
				provenance: this.provenance.trim()
			},
			source: {
				sourceNamespace: 'source',
				selectedSplits: selected,
				descriptors: descriptors.map((entry) => ({
					descriptorFileId: entry.fileId,
					...(yolo ? {} : { imageRootFileId: this.imageRoots[entry.fileId] ?? null }),
					kind,
					release: 'default',
					split: yolo ? (selected[0] ?? 'train') : (entry.splits[0] ?? 'train')
				}))
			},
			compatibility: Object.keys(this.compatibility).length ? this.compatibility : null,
			mappings
		};
	}

	/**
	 * Check the current settings, one request at a time, until the draft matches
	 * them. Returns whether the draft on screen is current.
	 */
	async check(): Promise<boolean> {
		if (this.lifetime?.aborted || this.checking) return false;
		if (this.#consentContext !== this.#context) this.#consents = {};
		this.checking = true;
		this.failedKey = null;
		let last: ApiFailure | null = null;
		let tried = '';
		try {
			for (let round = 0; round < 4 && this.checkable && this.checkedKey !== this.key; round += 1) {
				const settings = this.settingsKey;
				const key = (tried = this.key);
				const edit = this.edit();
				if (!edit) break;
				const answer = await this.routes.dryRun(this.jobId, edit);
				if (this.lifetime?.aborted) return false;
				if (answer.ok) {
					this.draft = answer.value;
					// Without mappings the server proposes its own: the user's choices go on top next.
					const applied = edit.mappings || !Object.keys(this.classes).length;
					this.#checkedSettings = applied ? settings : null;
					this.checkedKey = applied ? key : null;
					this.checkFailure = null;
					this.idTaken = false;
					continue;
				}
				if (key !== this.key) continue;
				if (staleDraft(answer.failure)) {
					// Another check moved the revision on: read it and check again.
					last = answer.failure;
					const latest = await this.routes.draft(this.jobId);
					if (this.lifetime?.aborted) return false;
					if (!latest.ok && (latest.failure.kind !== 'rejected' || latest.failure.status !== 404))
						return this.#checkFailed(latest.failure);
					// An interrupted check leaves no draft: the next one starts without a revision.
					this.draft = latest.ok ? latest.value : null;
					this.checkedKey = null;
					continue;
				}
				if (fieldCode(answer.failure, 'datasetId')?.startsWith('destination_')) {
					this.idTaken = true;
					// Asked once per destination: the same ID stays taken until something changes.
					this.failedKey = key;
					this.checkedKey = null;
					this.checkFailure = null;
					return false;
				}
				return this.#checkFailed(answer.failure);
			}
			// The same settings didn't settle: stop instead of checking them forever.
			if (this.checkable && this.checkedKey !== this.key && tried === this.key)
				return this.#checkFailed(last);
		} finally {
			this.checking = false;
		}
		return this.current;
	}

	#checkFailed(failure: ApiFailure | null): false {
		this.checkFailure = failure;
		this.failedKey = this.key;
		this.checkedKey = null;
		return false;
	}

	/** Why Import can't run right now, or null. */
	get blockedBy(): 'settings' | 'findings' | 'checking' | 'upload' | 'unchecked' | null {
		if (this.problems.length) return 'settings';
		if (!this.sourceReady) return 'upload';
		if (this.pending) return 'checking';
		if (this.refusals.length) return 'settings';
		// Import tries a check that got no answer again.
		if (this.failedKey === this.key) return null;
		if (!this.current) return 'unchecked';
		if (this.blockers.length || !this.draft?.acceptedHash) return 'findings';
		return null;
	}

	/** The single Import action. Waits for the upload and check, then commits once. */
	async submit(): Promise<void> {
		if (
			this.lifetime?.aborted ||
			this.commitState === 'committing' ||
			this.commitState === 'published'
		)
			return;
		this.commitFailure = null;
		this.commitState = 'waiting';
		await this.settle();
	}

	/** An edit after Import was chosen takes it back: only what is on screen then is imported. */
	withdraw(): void {
		if (this.commitState === 'waiting') this.commitState = 'idle';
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
		// An edit or a closed screen during the check took Import back.
		if ((this.commitState as CommitState) !== 'waiting') return;
		if (this.blockers.length || !this.draft?.acceptedHash) {
			this.commitState = 'idle';
			return;
		}
		await this.#commit();
	}

	async #commit(): Promise<void> {
		this.commitState = 'committing';
		const submittedKey = this.key;
		for (let attempt = 0; attempt < 2; attempt += 1) {
			if (this.lifetime?.aborted) return;
			if (this.key !== submittedKey) break;
			const draft = this.draft!;
			const answer = await this.routes.commit(this.jobId, {
				revision: draft.revision,
				acceptedHash: draft.acceptedHash!
			});
			// A terminal job event can stop the session before its own receipt arrives.
			if (answer.ok) {
				this.published = answer.value;
				this.commitState = 'published';
				return;
			}
			if (this.lifetime?.aborted) return;
			if (!staleDraft(answer.failure)) {
				this.commitFailure = answer.failure;
				this.commitState = 'failed';
				return;
			}
			// Stale: check again without asking. Only a different outcome needs the user.
			if (this.key !== submittedKey) break;
			const before = draft.acceptedHash;
			const latest = await this.routes.draft(this.jobId);
			if (this.lifetime?.aborted) return;
			if (!latest.ok) {
				this.#checkFailed(latest.failure);
				this.commitFailure = latest.failure;
				this.commitState = 'failed';
				return;
			}
			if (this.key !== submittedKey) break;
			this.draft = latest.value;
			this.checkedKey = null;
			if (!(await this.check()) || this.draft?.acceptedHash !== before) break;
		}
		if (!this.lifetime?.aborted) this.commitState = 'changed';
	}
}
