import { getContext, setContext } from 'svelte';
import type { LabelloApi } from '#lib/api/client.js';
import type { BuildIdentity, DatasetSummary } from '#lib/api/contract.js';
import type { BuildUpdate, SaveBarrier } from '#lib/build/update.svelte.js';
import type { Identity } from '#lib/identity/identity.svelte.js';
import type { Session } from '#lib/identity/session.js';
import type { LiveEvents } from '#lib/live/invalidation.js';
import type { SessionStream } from '#lib/live/stream.svelte.js';
import type { Overlay } from '#lib/navigation/overlays.js';
import type { WorkCoordinator } from '#lib/work/coordinator.svelte.js';

const apiKey = Symbol('labello-api');
const workKey = Symbol('labello-work-coordinator');

export function provideApi(api: LabelloApi): LabelloApi {
	return setContext(apiKey, api);
}

export function useApi(): LabelloApi {
	const api = getContext<LabelloApi | undefined>(apiKey);
	if (!api) throw new Error('The Labello API is not provided');
	return api;
}

/** One coordinator per browser tab, owned by the shell, so routes never claim on mount. */
export function provideWork(work: WorkCoordinator): WorkCoordinator {
	return setContext(workKey, work);
}

export function useWork(): WorkCoordinator {
	const work = getContext<WorkCoordinator | undefined>(workKey);
	if (!work) throw new Error('The work coordinator is not provided');
	return work;
}

/** What the shell offers the screens inside it. Feature packages read session state here. */
export interface ShellServices {
	readonly session: Session | undefined;
	readonly catalog: readonly DatasetSummary[] | undefined;
	/** `error` with a `catalog` means the last refresh failed and the list may be stale. */
	readonly catalogState: 'pending' | 'error' | 'success';
	refreshCatalog(): void;
	readonly identity: Identity;
	readonly stream: SessionStream;
	readonly live: LiveEvents;
	readonly update: BuildUpdate;
	/** Register writes and unsaved input here so the managed reload waits for them. */
	readonly barrier: SaveBarrier;
	readonly serverBuild: BuildIdentity | undefined;
	readonly serverBuildState: 'pending' | 'error' | 'success';
	refreshServerBuild(): void;
	readonly signingOut: boolean;
	signOut(): Promise<void>;
	/**
	 * Call after any session mutation settles, successful or not: the tab
	 * re-reads `GET /me` under a new epoch and tells sibling tabs. Resolves
	 * with that answer, or `undefined` when the server could not say.
	 */
	sessionChanged(): Promise<Session | undefined>;
	openOverlay(overlay: Overlay, opener?: HTMLElement | null): void;
	closeOverlay(): void;
}

const shellKey = Symbol('labello-shell');

export function provideShell(shell: ShellServices): ShellServices {
	return setContext(shellKey, shell);
}

export function useShell(): ShellServices {
	const shell = getContext<ShellServices | undefined>(shellKey);
	if (!shell) throw new Error('The shell is not provided');
	return shell;
}
