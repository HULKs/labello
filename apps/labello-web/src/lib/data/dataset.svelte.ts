import type { DatasetRole, DatasetSummary } from '#lib/api/contract.js';
import type { ShellServices } from '#lib/app-context.js';
import { queryKeys } from '#lib/query.js';

/**
 * The signed-in account's view of one dataset, for feature screens. Roles only
 * decide what the client offers; the server authorizes every read again.
 */
export class DatasetView {
	#shell: ShellServices;
	#datasetId: () => string;

	constructor(shell: ShellServices, datasetId: () => string) {
		this.#shell = shell;
		this.#datasetId = datasetId;
	}

	get id(): string {
		return this.#datasetId();
	}

	get userId(): string {
		const session = this.#shell.session;
		return session?.kind === 'signedIn' ? session.info.account.userId : '';
	}

	get summary(): DatasetSummary | undefined {
		return this.#shell.catalog?.find((entry) => entry.datasetId === this.id);
	}

	get name(): string {
		return this.summary?.name ?? this.id;
	}

	get roles(): readonly DatasetRole[] {
		return this.summary?.roles ?? [];
	}

	get isAdmin(): boolean {
		return this.roles.includes('data_admin');
	}

	/** Reviewers and data admins may return completed work to review. */
	get canReturn(): boolean {
		return this.roles.includes('reviewer') || this.isAdmin;
	}

	/** A query key under this account and dataset, so stream events and sign-out reach it. */
	key(...parts: readonly unknown[]): readonly unknown[] {
		return [...queryKeys.dataset(this.userId, this.id), ...parts];
	}
}

/** `/api` resource URLs outside the generated contract (image previews), kept in one place. */
export function imagePreviewUrl(
	datasetId: string,
	imageId: string,
	profile: 'thumbnail_v1' | 'data_saver_v1',
	base = '/api'
): string {
	return `${base}/datasets/${encodeURIComponent(datasetId)}/images/${encodeURIComponent(imageId)}/encoded-preview?profile=${profile}`;
}
