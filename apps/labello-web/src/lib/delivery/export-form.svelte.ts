import type { ApiFailure, ApiResult } from '#lib/api/client.js';
import type {
	ExportOptions,
	ExportPreview,
	ExportSplit,
	JobResource,
	SubmitExport
} from '#lib/api/contract.js';
import { staleRevision } from '#lib/api/errors.js';

export type ExportProfile = ExportOptions['profile'];
export type ClassSelection = ExportOptions['classes'][number];

export interface ExportRoutes {
	preview(datasetId: string, options: ExportOptions): Promise<ApiResult<ExportPreview>>;
	submit(body: SubmitExport): Promise<ApiResult<JobResource>>;
}

export const exportSplits: readonly ExportSplit[] = ['train', 'val', 'test'];

export type ExportProblem = 'noClasses' | 'noSplits';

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
		preview.classes.map((entry) => entry.name)
	]);
}

/**
 * One export's options and their live preview (decision U1). Every change
 * previews again with the server; Export submits the revision of the preview
 * on screen. A stale revision previews again silently and submits when the
 * outcome is unchanged; otherwise the user sees the new preview first.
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
	submitState = $state<'idle' | 'submitting' | 'changed' | 'failed'>('idle');
	submitFailure = $state<ApiFailure | null>(null);

	constructor(
		readonly datasetId: string,
		private readonly routes: ExportRoutes
	) {}

	get options(): ExportOptions {
		return {
			profile: this.profile,
			classes: this.classes,
			splits: this.splits,
			fallbackSplit: this.fallbackSplit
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
		this.submitState = 'idle';
	}

	toggleSplit(split: ExportSplit, on: boolean): void {
		const rest = this.splits.filter((entry) => entry !== split);
		this.splits = on
			? exportSplits.filter((entry) => entry === split || rest.includes(entry))
			: rest;
		this.submitState = 'idle';
	}

	setProfile(profile: ExportProfile, classes: ClassSelection[]): void {
		this.profile = profile;
		this.classes = classes;
		this.submitState = 'idle';
	}

	/** Preview the options on screen, one request at a time, until they match. */
	async refresh(force = false): Promise<boolean> {
		if (this.previewing) return false;
		if (force) this.previewKey = null;
		this.previewing = true;
		try {
			for (let round = 0; round < 4 && !this.problems.length; round += 1) {
				const key = this.key;
				if (this.previewKey === key) break;
				const answer = await this.routes.preview(this.datasetId, this.options);
				if (!answer.ok) {
					this.previewFailure = answer.failure;
					return false;
				}
				this.preview = answer.value;
				this.previewKey = key;
				this.previewFailure = null;
			}
		} finally {
			this.previewing = false;
		}
		return this.current;
	}

	/** The single Export action. Returns the job the server admitted, or null. */
	async submit(): Promise<JobResource | null> {
		if (this.submitState === 'submitting' || this.blockedBy) return null;
		this.submitState = 'submitting';
		this.submitFailure = null;
		for (let attempt = 0; attempt < 2; attempt += 1) {
			const shown = this.preview!;
			const answer = await this.routes.submit({
				datasetId: this.datasetId,
				options: this.options,
				revision: shown.revision
			});
			if (answer.ok) {
				this.submitState = 'idle';
				return answer.value;
			}
			if (!staleRevision(answer.failure)) {
				this.submitFailure = answer.failure;
				this.submitState = 'failed';
				return null;
			}
			// The dataset moved on: preview again and only ask if the outcome changed.
			if (!(await this.refresh(true)) || outcomeOf(this.preview!) !== outcomeOf(shown)) break;
			if (this.blockedBy) break;
		}
		this.submitState = 'changed';
		return null;
	}
}
