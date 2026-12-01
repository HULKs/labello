<script lang="ts">
	import { onDestroy, tick, untrack, type Snippet } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { navigating, page } from '$app/state';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { createLabelloApi, type ApiFailure } from '#lib/api/client.js';
	import type { BuildIdentity, DatasetSummary } from '#lib/api/contract.js';
	import { provideApi, provideShell, provideWork, type ShellServices } from '#lib/app-context.js';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import { clientBuild, reloadPage } from '#lib/build/identity.js';
	import { BuildUpdate, SaveBarrier, type HoldReason } from '#lib/build/update.svelte.js';
	import { useFeedback } from '#lib/feedback/feedback.svelte.js';
	import { Identity, openSessionChannel } from '#lib/identity/identity.svelte.js';
	import { readSession, sessionOwner, type Session } from '#lib/identity/session.js';
	import { invalidatedBy, LiveEvents } from '#lib/live/invalidation.js';
	import { browserStreamEnvironment, SessionStream } from '#lib/live/stream.svelte.js';
	import { decideAccess, routeNeed } from '#lib/navigation/access.js';
	import { rememberDataset } from '#lib/navigation/recent.js';
	import { safeNext, signInPath } from '#lib/navigation/next.js';
	import { overlayFrom, withOverlay, type Overlay } from '#lib/navigation/overlays.js';
	import { queryKeys } from '#lib/query.js';
	import { shell, work as workCopy } from '#lib/strings/en.js';
	import { BoxObjectsWork } from '#lib/work/box-objects.svelte.js';
	import { workflowFromRoute } from '#lib/work/route.js';
	import { settleGuard, stallAfter, within, type GuardResult } from '#lib/work/session-guard.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Dialog } from '#lib/components/ui/dialog/index.js';
	import OutcomeNotice from '#lib/components/work/OutcomeNotice.svelte';
	import CommandSearch from '#lib/components/actions/CommandSearch.svelte';
	import AccessNotice from './AccessNotice.svelte';
	import AccountNotice from './AccountNotice.svelte';
	import AppBar from './AppBar.svelte';
	import OverlayHost from './OverlayHost.svelte';
	import SessionCheck from './SessionCheck.svelte';
	import UpdateNotice from './UpdateNotice.svelte';

	let { children }: { children: Snippet } = $props();

	const queryClient = useQueryClient();
	const feedback = useFeedback();

	// --- session and account boundary -----------------------------------------

	const identity = new Identity(queryClient, {
		channel: openSessionChannel(),
		// The previous account's cache is already purged here. Its leases are not
		// released for it: the workspace stops acting, and the server lets them expire.
		onChange: () => work.follow(undefined)
	});

	const api = provideApi(
		createLabelloApi({
			csrfToken: () => {
				const current = queryClient.getQueryData<Session>(queryKeys.session);
				return current?.kind === 'signedIn' ? current.info.csrfToken : undefined;
			},
			// Any 401 may mean another tab signed out or the session expired.
			onUnauthorized: () => identity.revalidate()
		})
	);
	const work = provideWork(new BoxObjectsWork(api));

	const sessionQuery = createQuery(() => ({
		queryKey: queryKeys.session,
		// Stamped with the epoch the request started in: an answer to a request
		// sent before another tab's session change can never confirm the next one.
		queryFn: (): Promise<Session> => identity.read(() => readSession(api)),
		structuralSharing: false,
		staleTime: 60_000,
		refetchOnWindowFocus: true
	}));
	// While another tab's session change is unconfirmed, nothing account-scoped
	// renders and no work runs: the tab shows no account at all.
	const session = $derived(identity.uncertain ? undefined : sessionQuery.data);
	const owner = $derived(sessionOwner(session));
	const signedIn = $derived(session?.kind === 'signedIn' ? session.info : undefined);

	$effect(() => {
		const current = sessionQuery.data;
		if (current) untrack(() => identity.observe(current));
	});

	const catalogQuery = createQuery(() => ({
		queryKey: queryKeys.datasets(owner ?? ''),
		queryFn: async (): Promise<DatasetSummary[]> => {
			const result = await api.datasets();
			if (!result.ok) throw new Error(result.failure.kind);
			return result.value;
		},
		enabled: !!owner
	}));
	const catalog = $derived(owner ? catalogQuery.data : undefined);

	// --- live stream -------------------------------------------------------------

	const live = new LiveEvents();
	const stream = new SessionStream(browserStreamEnvironment(), {
		event: (event) => {
			const userId = identity.owner;
			if (!userId) return;
			for (const queryKey of invalidatedBy(event, userId)) {
				void queryClient.invalidateQueries({ queryKey });
			}
			live.emit(event);
		},
		revalidate: (reason) => {
			const userId = identity.owner;
			void queryClient.invalidateQueries({ queryKey: queryKeys.session });
			if (userId) void queryClient.invalidateQueries({ queryKey: queryKeys.account(userId) });
			// A new connection may mean a restarted server, possibly a new release.
			if (reason !== 'poll') void queryClient.invalidateQueries({ queryKey: queryKeys.build });
		},
		closed: () => identity.revalidate()
	});

	$effect(() => {
		const userId = owner;
		untrack(() => (userId ? stream.connect(userId) : stream.disconnect()));
	});

	// --- build identity and managed reload ------------------------------------------

	const barrier = new SaveBarrier();
	const update = new BuildUpdate({
		client: clientBuild,
		barrier,
		storage: sessionStorageOrUndefined(),
		reload: reloadPage
	});

	const buildQuery = createQuery(() => ({
		queryKey: queryKeys.build,
		queryFn: async (): Promise<BuildIdentity> => {
			const result = await api.buildInformation();
			if (!result.ok) throw new Error(result.failure.kind);
			return result.value;
		},
		staleTime: 60_000,
		refetchInterval: 5 * 60_000,
		refetchOnWindowFocus: true
	}));

	$effect(() => {
		const server = buildQuery.data;
		if (server) untrack(() => update.observe(server));
	});
	$effect(() => {
		update.navigating = !!navigating.type;
	});
	$effect(() => {
		// Reading `state` subscribes to the barrier, navigation and the server build.
		void update.state;
		untrack(() => update.evaluate());
	});

	// A command on its way to the server must land before the tab reloads, even
	// after the user left the workspace that sent it.
	onDestroy(barrier.guard(work));

	// --- routes and access ------------------------------------------------------

	const routeWorkflow = $derived(workflowFromRoute(page.route.id, page.params, page.url));
	const need = $derived(routeNeed(page.route.id, page.params));

	// A dataset missing from a cached list may simply be new: refetch once
	// before saying it is unavailable.
	let confirmedMissing = $state<string | undefined>();
	const decided = $derived(decideAccess(need, session, catalog));
	const access = $derived(
		decided.kind === 'noDataset' && confirmedMissing !== decided.datasetId
			? ({ kind: 'checking' } as const)
			: decided
	);
	$effect(() => {
		if (decided.kind !== 'noDataset' || confirmedMissing === decided.datasetId) return;
		const datasetId = decided.datasetId;
		untrack(() => {
			void catalogQuery.refetch().finally(() => (confirmedMissing = datasetId));
		});
	});

	let signingOut = $state(false);
	let stay = $state<HTMLElement | null>(null);

	$effect(() => {
		if (signingOut) return;
		if (access.kind === 'signIn') {
			const target = signInPath(page.url);
			// signInPath() builds an in-app /login path.
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			untrack(() => void goto(target, { replace: true }));
		} else if (page.route.id === '/login' && signedIn) {
			const next = safeNext(page.url.searchParams.get('next')) ?? '/datasets';
			// `next` is validated as an in-app path.
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			untrack(() => void goto(next, { replace: true }));
		}
	});

	$effect(() => {
		if (need.kind === 'dataset' && access.kind === 'allowed' && owner) {
			rememberDataset(owner, need.datasetId);
		}
	});

	// The one place the tab's route reaches the coordinator. Leaving a workflow,
	// switching to another or signing out deactivates it; nothing here claims.
	$effect(() => {
		const route = signedIn && access.kind === 'allowed' ? routeWorkflow : undefined;
		untrack(() => work.follow(route));
	});

	/** A fresh `GET /me`, or `undefined` when the server could not say. */
	async function rereadSession(): Promise<Session | undefined> {
		try {
			return await queryClient.fetchQuery({
				queryKey: queryKeys.session,
				queryFn: () => identity.read(() => readSession(api)),
				staleTime: 0,
				retry: false
			});
		} catch {
			return undefined;
		}
	}

	async function signOut(): Promise<void> {
		if (signingOut) return;
		signingOut = true;
		try {
			// Writes on their way land first; then the tab leaves its work while
			// the session still exists. Work that is not safe is never dropped
			// without the user's say.
			if (!(await readyToSignOut())) return;
			identity.expectChange();
			// A reload, managed or by hand, waits for the sign-out to settle.
			const signedOut = await barrier.track(logOut());
			if (!signedOut) {
				identity.cancelExpectedChange();
				feedback.toast(shell.signOutFailed, { tone: 'error' });
				return;
			}
			queryClient.setQueryData(queryKeys.session, () => signedOut);
			identity.announce();
			await goto(resolve('/login'));
		} finally {
			signingOut = false;
		}
	}

	/** `POST /logout`, then the session it left: `undefined` while one still exists. */
	async function logOut(): Promise<Session | undefined> {
		let result = await api.logout();
		if (!result.ok && isCsrfFailure(result.failure)) {
			// The token may be stale (another tab rotated the session): read
			// the current one and try once more.
			const current = await rereadSession();
			if (current?.kind === 'signedIn') result = await api.logout();
		}
		if (result.ok) return identity.stamp({ kind: 'signedOut', reason: 'unauthenticated' });
		// A rejected logout is not a sign-out. Only the server's word that no
		// session exists signs this tab out.
		const now = await rereadSession();
		return now?.kind === 'signedOut' ? now : undefined;
	}

	/** Why sign-out is waiting on the user, while it is. */
	let signOutHold = $state<HoldReason | undefined>();
	let answerHold: ((proceed: boolean) => void) | undefined;

	function askSignOut(reason: HoldReason): Promise<boolean> {
		return new Promise((settle) => {
			signOutHold = reason;
			answerHold = (proceed) => {
				signOutHold = undefined;
				answerHold = undefined;
				settle(proceed);
			};
		});
	}

	/**
	 * Wait for the work coordinator to leave its work. After `stallAfter` the
	 * user may sign out anyway; if the coordinator reports unsaved or unknown
	 * work, the user decides. `true` to proceed with the sign-out.
	 */
	async function readyToSignOut(): Promise<boolean> {
		const prepared = settleGuard(() => work.prepareSessionChange());
		let result: GuardResult | undefined;
		while (!result) {
			const waited = await within(prepared, stallAfter);
			if (waited.settled) {
				result = waited.value;
				break;
			}
			const choice = await Promise.race([askSignOut('stalled'), prepared]);
			if (choice === true) return true;
			if (choice !== false) {
				// The work settled while the question was open: it no longer applies.
				answerHold?.(false);
				result = choice;
			}
		}
		return result.ok || (await askSignOut(result.reason));
	}

	function isCsrfFailure(failure: ApiFailure): boolean {
		return failure.kind === 'rejected' && failure.envelope.code === 'csrfFailure';
	}

	// --- overlays -------------------------------------------------------------

	// A shallow navigation changes the address bar but not `page.url`: the
	// route underneath stays as it was. Overlays read the address bar.
	const shownUrl = $derived(page.shallow?.url ?? page.url);
	const overlay = $derived(overlayFrom(shownUrl));
	let opener: HTMLElement | null = null;
	/** Where the page was scrolled when an overlay opened; restored when it closes. */
	let scrolledTo: { x: number; y: number } | undefined;

	function openOverlay(next: Overlay, from?: HTMLElement | null): void {
		opener =
			from ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
		if (!overlay) scrolledTo = { x: window.scrollX, y: window.scrollY };
		// Shallow routing: the route and its workspace stay mounted underneath.
		// The overlay keeps the current, already resolved path and adds query state.
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		void goto(withOverlay(shownUrl, next), { shallow: true, state: { overlay: true } });
	}

	function closeOverlay(): void {
		if (!overlayFrom(shownUrl)) return;
		if (page.state.overlay) history.back();
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		else void goto(withOverlay(shownUrl, undefined), { shallow: true, replace: true });
	}

	// Closing returns to the work as it was, scrolled where the user left it,
	// whether through Close, Escape or Back.
	$effect(() => {
		if (overlay || !scrolledTo) return;
		const { x, y } = scrolledTo;
		scrolledTo = undefined;
		void tick().then(() => requestAnimationFrame(() => window.scrollTo(x, y)));
	});

	function returnFocus(): HTMLElement | null {
		const target = opener?.isConnected ? opener : document.getElementById('work-area');
		opener = null;
		return target;
	}

	offerAction('openSettings', {
		run: () => openOverlay({ kind: 'settings' }),
		enabled: () => !!signedIn
	});

	const services: ShellServices = {
		get session() {
			return session;
		},
		get catalog() {
			return catalog;
		},
		get catalogState() {
			return catalogQuery.status;
		},
		refreshCatalog: () => void catalogQuery.refetch(),
		identity,
		stream,
		live,
		update,
		barrier,
		get serverBuild() {
			return buildQuery.data;
		},
		get serverBuildState() {
			return buildQuery.status;
		},
		refreshServerBuild: () => void buildQuery.refetch(),
		get signingOut() {
			return signingOut;
		},
		signOut,
		openOverlay,
		closeOverlay
	};
	provideShell(services);

	onDestroy(() => {
		stream.disconnect();
		identity.dispose();
		update.dispose();
	});

	function sessionStorageOrUndefined(): Storage | undefined {
		try {
			return sessionStorage;
		} catch {
			return undefined;
		}
	}
</script>

<a
	href="#work-area"
	class="sr-only z-50 rounded-control bg-lb-signal px-4 py-2.5 font-semibold text-lb-signal-ink focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
>
	{shell.skipToWork}
</a>

<div class="flex min-h-dvh flex-col">
	<AppBar />
	<UpdateNotice />
	{#if signedIn}<AccountNotice />{/if}
	<main
		id="work-area"
		tabindex="-1"
		class="flex min-h-0 flex-1 flex-col"
		aria-label={shell.workArea}
	>
		{#if need.kind === 'public'}
			{@render children()}
		{:else if identity.uncertain}
			<SessionCheck failed={sessionQuery.isError} retry={() => sessionQuery.refetch()} />
		{:else if sessionQuery.isError && !session}
			<div class="p-6">
				<OutcomeNotice
					state="danger"
					urgent
					title={workCopy.unreachable.title}
					body={workCopy.unreachable.body}
				>
					{#snippet actions()}
						<Button onclick={() => sessionQuery.refetch()}>{workCopy.retry}</Button>
					{/snippet}
				</OutcomeNotice>
			</div>
		{:else if access.kind === 'allowed'}
			{@render children()}
		{:else if access.kind === 'noDataset' || access.kind === 'noRole' || access.kind === 'notCreator'}
			<AccessNotice {access} />
		{/if}
		<!-- `checking` and `signIn` render nothing: the ground stays still until the answer. -->
	</main>
</div>

{#if signedIn}
	<OverlayHost {overlay} onclose={closeOverlay} {returnFocus} />
	<CommandSearch />
{/if}

{#if signOutHold}
	{@const copy = shell.signOutHold[signOutHold]}
	<Dialog
		bind:open={() => !!signOutHold, (open) => !open && answerHold?.(false)}
		title={shell.signOutHold.title}
		description={copy.body}
		initialFocus={() => stay}
	>
		{#snippet footer()}
			<Button bind:ref={stay} onclick={() => answerHold?.(false)}>{copy.stay}</Button>
			<Button variant="dangerFilled" onclick={() => answerHold?.(true)}>
				{shell.signOutHold.anyway}
			</Button>
		{/snippet}
	</Dialog>
{/if}
