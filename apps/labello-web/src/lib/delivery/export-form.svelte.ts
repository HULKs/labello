import type { ApiFailure, ApiResult } from '#lib/api/client.js';
import type {
	ExportOptions,
	ExportPreview,
	ExportSplit,
	JobResource,
	SubmitExport
} from '#lib/api/contract.js';
import { Submission } from '#lib/submission/submission.svelte.js';

export type ExportProfile = ExportOptions['profile'];
export type ClassSelection = ExportOptions['classes'][number];

export interface ExportRoutes {
	preview(datasetId: string, options: ExportOptions): Promise<ApiResult<ExportPreview>>;
	submit(body: SubmitExport): Promise<ApiResult<JobResource>>;
}

export const exportSplits: readonly ExportSplit[] = ['train', 'val', 'test'];

export type ExportProblem = 'noClasses' | 'noSplits';

/** An image the import put in several splits; someone has to pick one. */
export interface SplitConflict {
	imageId: string;
	memberships: readonly string[];
}

const same = (a: ClassSelection, b: ClassSelection) =>
	a.taskId === b.taskId && a.classId === b.classId;

/** What the user decides on: a re-preview that gives the same outcome needs no question. */
export function outcomeOf(preview: ExportPreview): string {
	return JSON.stringify([
		preview.includedImages,
		preview.omittedImages,
		preview.blockingImages,
		preview.emptyImages,
		preview.objects,
		preview.omissionCounts,
		preview.classes.map((entry) => entry.name),
		preview.blockers
	]);
}

/**
 * One export's options and their live preview (decision U1). Every change
 * previews again with the server; Export submits the options and revision of
 * the preview on screen through a `Submission`, which edits can't disturb.
 */
export class ExportForm {
	profile = $state<ExportProfile>('ultralytics_yolo_detect_v1');
	classes = $state<ClassSelection[]>([]);
	splits = $state<ExportSplit[]>([...exportSplits]);
	fallbackSplit = $state<ExportSplit>('train');

	preview = $state<ExportPreview | null>(null);
	previewKey = $state<string | null>(null);
	previewing = $state(false);
	previewFailure = $state<ApiFailure | null>(null);
	/** Images in several splits, kept on screen after their choice resolved them. */
	conflicts = $state.raw<SplitConflict[]>([]);
	splitChoices = $state.raw<Record<string, ExportSplit>>({});
	/** The choice for every conflict, including ones the server names later. */
	everyChoice = $state<ExportSplit | null>(null);
	readonly submission: Submission<ExportOptions, ExportPreview>;

	constructor(
		readonly datasetId: string,
		private readonly routes: ExportRoutes
	) {
		this.submission = new Submission(
			{
				check: (options) => routes.preview(datasetId, options),
				submit: (options, revision) => routes.submit({ datasetId, options, revision }),
				outcome: outcomeOf,
				ready: (preview) =>
					!preview.blockingImages && !preview.blockers.length && !!preview.includedImages
			},
			() => this.key
		);
	}

	/** The classes' order is their numbering in the exported files. */
	get options(): ExportOptions {
		return {
			profile: this.profile,
			classes: this.classes,
			classOrder: this.classes,
			splits: this.splits,
			fallbackSplit: this.fallbackSplit,
			splitChoices: this.splitChoices
		};
	}

	get key(): string {
		return JSON.stringify(this.options);
	}

	get problems(): ExportProblem[] {
		const problems: ExportProblem[] = [];
		if (!this.classes.length) problems.push('noClasses');
		if (!this.splits.length) problems.push('noSplits');
		return problems;
	}

	get current(): boolean {
		return !!this.preview && this.previewKey === this.key && !this.previewing;
	}

	/** Why Export can't run now, or null. */
	get blockedBy(): ExportProblem | 'previewing' | 'blockers' | 'empty' | 'failed' | null {
		const [problem] = this.problems;
		if (problem) return problem;
		if (this.previewing || this.previewKey !== this.key) {
			return this.previewFailure && !this.previewing ? 'failed' : 'previewing';
		}
		if (!this.preview) return 'previewing';
		if (this.preview.blockingImages || this.preview.blockers.length) return 'blockers';
		if (!this.preview.includedImages) return 'empty';
		return null;
	}

	includes(selection: ClassSelection): boolean {
		return this.classes.some((entry) => same(entry, selection));
	}

	toggleClass(selection: ClassSelection, on: boolean): void {
		const rest = this.classes.filter((entry) => !same(entry, selection));
		this.classes = on ? [...rest, selection] : rest;
	}

	toggleSplit(split: ExportSplit, on: boolean): void {
		const rest = this.splits.filter((entry) => entry !== split);
		this.splits = on
			? exportSplits.filter((entry) => entry === split || rest.includes(entry))
			: rest;
	}

	setProfile(profile: ExportProfile, classes: ClassSelection[]): void {
		this.profile = profile;
		this.classes = classes;
	}

	/** Give a class the number before (-1) or after (1) its own. */
	moveClass(selection: ClassSelection, by: -1 | 1): void {
		const from = this.classes.findIndex((entry) => same(entry, selection));
		const to = from + by;
		if (from < 0 || to < 0 || to >= this.classes.length) return;
		const next = [...this.classes];
		[next[from], next[to]] = [next[to]!, next[from]!];
		this.classes = next;
	}

	chooseSplit(imageId: string, split: ExportSplit): void {
		this.everyChoice = null;
		this.splitChoices = { ...this.splitChoices, [imageId]: split };
	}

	chooseEverySplit(split: ExportSplit): void {
		this.everyChoice = split;
		this.splitChoices = Object.fromEntries(this.conflicts.map((entry) => [entry.imageId, split]));
	}

	#adopt(preview: ExportPreview, key: string): void {
		this.preview = preview;
		this.previewKey = key;
		this.previewFailure = null;
		const named = preview.blockers.filter((entry) => entry.imageId);
		const conflicting = named.filter((entry) => entry.reason === 'split_conflict');
		// The server rejects a choice for an image that no longer needs one.
		const settled = named
			.filter((entry) => entry.reason === 'unexpected_split_choice')
			.map((entry) => entry.imageId);
		if (!conflicting.length && !settled.length) return;
		const known = this.conflicts.filter(
			(entry) =>
				entry.imageId in this.splitChoices &&
				!settled.includes(entry.imageId) &&
				!conflicting.some((row) => row.imageId === entry.imageId)
		);
		this.conflicts = [
			...known,
			...conflicting.map((row) => ({ imageId: row.imageId!, memberships: row.memberships }))
		];
		const every = this.everyChoice;
		if (!every && !settled.length) return;
		this.splitChoices = Object.fromEntries([
			...Object.entries(this.splitChoices).filter(([imageId]) => !settled.includes(imageId)),
			...(every ? conflicting.map((row) => [row.imageId!, every] as const) : [])
		]);
	}

	/** Preview the options on screen, one request at a time, until they match. */
	async refresh(): Promise<boolean> {
		if (this.submission.stopped || this.previewing) return false;
		this.previewing = true;
		try {
			for (let round = 0; round < 4 && !this.problems.length; round += 1) {
				const key = this.key;
				if (this.previewKey === key) break;
				const answer = await this.routes.preview(this.datasetId, this.options);
				if (this.submission.stopped) return false;
				if (!answer.ok) {
					this.previewFailure = answer.failure;
					return false;
				}
				this.#adopt(answer.value, key);
			}
		} finally {
			this.previewing = false;
		}
		return this.current;
	}

	/** The single Export action. Returns the job the server admitted, or null. */
	async submit(): Promise<JobResource | null> {
		if (this.blockedBy) return null;
		const key = this.key;
		return this.submission.run($state.snapshot(this.options), this.preview!, (preview) => {
			// After an edit the new options preview themselves.
			if (this.key === key) this.#adopt(preview, key);
		});
	}
}
