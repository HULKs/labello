<script lang="ts">
	import { onDestroy, tick, untrack, type Snippet } from 'svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { navigating, page } from '$app/state';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { createLabelloApi, type ApiFailure } from '#lib/api/client.js';
	import { unwrap } from '#lib/api/errors.js';
	import type { BuildIdentity, DatasetSummary } from '#lib/api/contract.js';
	import { provideApi, provideShell, provideWork, type ShellServices } from '#lib/app-context.js';
	import { offerAction, useActions } from '#lib/actions/registry.svelte.js';
	import { clientBuild, reloadPage } from '#lib/build/identity.js';
	import { BuildUpdate, SaveBarrier, type HoldReason } from '#lib/build/update.svelte.js';
	import { jobAccess } from '#lib/delivery/jobs.js';
	import type { Feedback } from '#lib/feedback/feedback.svelte.js';
	import { Identity, openSessionChannel } from '#lib/identity/identity.svelte.js';
	import { readSession, sessionOwner, type Session } from '#lib/identity/session.js';
	import { invalidatedBy, LiveEvents, refreshReads } from '#lib/live/invalidation.js';
	import { browserStreamEnvironment, SessionStream } from '#lib/live/stream.svelte.js';
	import { decideAccess, routeNeed } from '#lib/navigation/access.js';
	import { rememberDataset } from '#lib/navigation/recent.js';
	import { safeNext, signInPath } from '#lib/navigation/next.js';
	import { overlayFrom, withOverlay, type Overlay } from '#lib/navigation/overlays.js';
	import { queryKeys } from '#lib/query.js';
	import { PreferencesEditor, providePreferences } from '#lib/settings/preferences.svelte.js';
	import { catalog as catalogCopy, shell, work as workCopy, workspace } from '#lib/strings/en.js';
	import { WorkCoordinator } from '#lib/work/coordinator.svelte.js';
	import { workSessionGuard } from '#lib/work/session-barrier.js';
	import { routeKind, workflowFromRoute } from '#lib/work/route.js';
	import { stallAfter, within, type GuardResult } from '#lib/work/session-guard.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Dialog } from '#lib/components/ui/dialog/index.js';
	import OutcomeNotice from '#lib/components/work/OutcomeNotice.svelte';
	import CommandSearch from '#lib/components/actions/CommandSearch.svelte';
	import SettingsPanel from '#lib/components/settings/SettingsPanel.svelte';
	import AccessNotice from './AccessNotice.svelte';
	import AccountNotice from './AccountNotice.svelte';
	import AppBar from './AppBar.svelte';
	import OverlayHost from './OverlayHost.svelte';
	import SessionCheck from './SessionCheck.svelte';
	import UpdateNotice from './UpdateNotice.svelte';

	let { children, feedback }: { children: Snippet; feedback: Feedback } = $props();

	const queryClient = useQueryClient();

	// --- session and account boundary -----------------------------------------

	const identity = new Identity(queryClient, {
		channel: openSessionChannel(),
		onUncertain: () => {
			clearSessionFeedback();
			work.suspend();
		},
		// The previous account's cache is already purged here. Its leases are not
		// released for it: the workspace stops acting, and the server lets them expire.
		onChange: () => {
			clearSessionFeedback();
			work.follow(undefined);
		},
		tabStorage: sessionStorageOrUndefined()
	});

	const api = provideApi(
		createLabelloApi({
			csrfToken: () => {
				const current = identity.session;
				return current?.kind === 'signedIn' ? current.info.csrfToken : undefined;
			},
			// Any 401 may mean another tab signed out or the session expired.
			onUnauthorized: () => identity.revalidate(),
			workspaceFor: (dataset, kind): string | undefined =>
				work.workspaceFor(sessionOwner(identity.session), dataset, kind),
			onWorkDenied: recheckWorkAccess
		})
	);
	const work = provideWork(new WorkCoordinator(api));

	let deniedEpoch = $state<number>();

	function recheckWorkAccess(token: string) {
		// Either the session-bound workspace or the dataset role may have changed.
		// Suspend immediately and discard even in-flight grants before reading both again.
		if (!work.ownsWorkspace(token)) return;
		void identity.changed();
		deniedEpoch = identity.epoch;
	}

	const sessionQuery = createQuery(() => ({
		queryKey: queryKeys.session,
		// Stamped with the epoch the request started in: an answer to a request
		// sent before another tab's session change can never confirm the next one.
		queryFn: (): Promise<Session> => identity.read(() => readSession(api)),
		structuralSharing: false,
		staleTime: 60_000,
		refetchOnWindowFocus: true
	}));
	// Effects follow the answer itself. A failed read keeps the last one, and
	// observing that again would ask the server again, without end.
	const answer = $derived(sessionQuery.data);
	// While another tab's session change is unconfirmed, nothing account-scoped
	// renders and no work runs: the tab shows no account at all.
	const session = $derived(identity.session);
	const owner = $derived(sessionOwner(session));
	const signedIn = $derived(session?.kind === 'signedIn' ? session.info : undefined);

	$effect(() => {
		const current = answer;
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

	// Incremental job refreshes reuse older pages. A grant change invalidates that
	// assumption even when every job on the first page is still visible.
	let previousAccess: string | undefined;
	$effect(() => {
		if (!owner || !signedIn || !catalog) {
			previousAccess = undefined;
			return;
		}
		const access = jobAccess(catalog, signedIn.canCreateDatasets);
		if (previousAccess !== undefined && previousAccess !== access) {
			void queryClient.resetQueries({ queryKey: queryKeys.jobs(owner) });
		}
		previousAccess = access;
	});

	// --- preferences --------------------------------------------------------------

	const preferences = providePreferences(
		new PreferencesEditor(
			(body) => api.preferences.save(body),
			() => api.preferences.read(),
			(value) => queryClient.setQueryData(queryKeys.preferences(value.userId), value)
		)
	);
	const preferencesQuery = createQuery(() => ({
		queryKey: queryKeys.preferences(owner ?? ''),
		queryFn: async () => unwrap(await api.preferences.read()),
		enabled: !!owner
	}));
	const savedPreferences = $derived(owner ? preferencesQuery.data : undefined);
	$effect(() => {
		const current = savedPreferences;
		untrack(() => preferences.receive(current ?? null));
	});
	const actionRegistry = useActions();
	$effect(() => {
		actionRegistry.overrides = preferences.overrides;
		actionRegistry.panModifier = preferences.panModifier;
	});

	// --- live stream -------------------------------------------------------------

	const live = new LiveEvents();
	const stream = new SessionStream(browserStreamEnvironment(), {
		event: (event) => {
			const userId = sessionOwner(identity.session);
			if (!userId) return;
			for (const queryKey of invalidatedBy(event, userId)) {
				void refreshReads(queryClient, queryKey);
			}
			live.emit(event);
		},
		revalidate: (reason) => {
			const userId = sessionOwner(identity.session);
			void queryClient.invalidateQueries({ queryKey: queryKeys.session });
			if (userId) {
				void refreshReads(queryClient, queryKeys.account(userId));
				// Inspect also holds a paged window outside the query cache.
				live.emit({ type: 'resync' });
			}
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
	const sessionGuard = workSessionGuard(work);
	onDestroy(barrier.guard(sessionGuard));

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

	let signOutPhase = $state<'preparing' | 'interrupted' | 'sending'>();
	const signingOut = $derived(signOutPhase !== undefined);
	// A completed leave must not expose Start while its answer is pending.
	// An explicit decision to discard applies only to edits made before it.
	const closingWork = $derived(
		signOutPhase === 'sending' ||
			(signOutPhase === 'preparing' && !work.selection && !work.leavingLosesInput)
	);
	let stay = $state<HTMLElement | null>(null);

	// Work routes share a title here. A blocked route has no page to
	// replace the previous title, so clear it at the same gate as the content.
	const shellTitle = $derived.by(() => {
		if (access.kind !== 'allowed') return shell.product;
		const kind = routeKind(page.route.id);
		if (!kind || need.kind !== 'dataset') return;
		const dataset = catalog?.find((entry) => entry.datasetId === need.datasetId);
		return dataset && !closingWork
			? `${workspace.destination[kind]} · ${dataset.name} · ${shell.product}`
			: shell.product;
	});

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

	// The one place the tab's route and account reach the coordinator. Leaving a
	// workflow, switching to another or signing out deactivates it; nothing here
	// claims. Restore any interrupted draft before the workspace mounts so
	// the first availability read can protect it if the server refuses access.
	$effect.pre(() => {
		if (identity.uncertain || signOutPhase === 'sending') return;
		const route = routeWorkflow;
		const userId = owner;
		const allowed = access.kind === 'allowed';
		untrack(() => work.follow(route, userId, allowed));
	});

	// The workspace and its navigation guard unmount during a session check.
	beforeNavigate((navigation) => {
		if (navigation.willUnload && work.hasUnsavedInput) navigation.cancel();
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

	/**
	 * The session a sign-out was asked for. It stays bound to that account
	 * across every wait and retry: another tab may switch this browser to a
	 * different account meanwhile, and that account is never signed out
	 * without being named to the user.
	 */
	interface SignOutTarget {
		owner: string;
		name: string;
		csrfToken: string;
	}

	function currentTarget(): SignOutTarget | undefined {
		if (identity.uncertain) return undefined;
		const current = session;
		if (current?.kind !== 'signedIn') return undefined;
		const { account, csrfToken } = current.info;
		return { owner: account.userId, name: account.displayName, csrfToken };
	}

	/** Who is signed in now, read again if another tab changed the session meanwhile. */
	async function settledTarget(): Promise<SignOutTarget | undefined> {
		if (identity.uncertain) await settleSession();
		return currentTarget();
	}

	/**
	 * Read `GET /me` until an answer of the current epoch decides the tab's
	 * identity. A sibling may announce a change while the read is on its way
	 * (each sibling that observes the change announces it): the newer epoch makes
	 * the answer stale or cancels the read, so it is read again in that epoch.
	 * `undefined` when the server could not say within the epoch it was asked in.
	 * Each sibling announces at most once per change it observes, so the
	 * epochs stop advancing; the bound only guards against a session that
	 * keeps changing.
	 */
	async function settleSession(): Promise<Session | undefined> {
		for (let attempt = 0; attempt < 20; attempt += 1) {
			const epoch = identity.epoch;
			const now = await rereadSession();
			if (now) identity.observe(now);
			if (!identity.uncertain) return identity.session;
			if (identity.epoch === epoch) return undefined;
		}
		return undefined;
	}

	/**
	 * After any session mutation this tab made, successful or not: start a new
	 * epoch, tell sibling tabs, and read who is signed in now. Only that
	 * answer, from a request started after the mutation settled, decides the
	 * tab's identity; until it arrives the tab shows "Checking your session…".
	 * `undefined` when the server could not say.
	 */
	async function sessionChanged(): Promise<Session | undefined> {
		await identity.changed();
		identity.announce();
		return settleSession();
	}

	async function signOut(): Promise<void> {
		if (signingOut) return;
		let target = currentTarget();
		if (!target) return;
		signOutPhase = 'preparing';
		try {
			// Writes on their way land first; then the tab leaves its work while
			// the session still exists. Work that is not safe is never dropped
			// without the user's say.
			if (!(await readyToSignOut(target))) return;
			for (;;) {
				// The account may have changed while this tab waited.
				const current = await settledTarget();
				if (!current) return;
				if (current.owner !== target.owner) {
					if (!(await askSignOut({ reason: 'accountChanged', name: current.name }))) return;
				}
				target = current;
				signOutPhase = 'sending';
				// The guard unmounts while logout is pending. Following a link now
				// must not discard input if this same owner is still signed in.
				work.suspend();
				identity.expectChange('signedOut');
				// A reload, managed or by hand, waits for the sign-out and the read after it.
				const { sent, now } = await barrier.track(logOut(target));
				if (now?.kind === 'signedOut') {
					await goto(resolve('/login'));
					return;
				}
				identity.cancelExpectedChange();
				// Another account is signed in now: it is never signed out unnamed.
				if (sent === 'changed') continue;
				if (now?.kind === 'signedIn' && now.info.account.userId === target.owner) {
					feedback.toast(shell.signOutFailed, { tone: 'error' });
				}
				return;
			}
		} finally {
			signOutPhase = undefined;
		}
	}

	/**
	 * `POST /logout` for `target`'s session only. No response is ever taken as
	 * the tab's identity: after every response, the first rejection included,
	 * the full session-change boundary runs (`sessionChanged`) and `now` is
	 * the fresh `GET /me` answer after the last one. `changed`: another
	 * account is signed in now, so nothing was retried.
	 */
	async function logOut(
		target: SignOutTarget
	): Promise<{ sent: 'sent' | 'changed'; now: Session | undefined }> {
		const result = await api.logout(target.csrfToken);
		const now = await sessionChanged();
		if (result.ok || !isCsrfFailure(result.failure)) return { sent: 'sent', now };
		// The token may be stale (another tab rotated the session): with the
		// fresh answer's token, try once more, but only for the same account.
		if (now?.kind !== 'signedIn') return { sent: 'sent', now };
		if (now.info.account.userId !== target.owner) return { sent: 'changed', now };
		await api.logout(now.info.csrfToken);
		return { sent: 'sent', now: await sessionChanged() };
	}

	/** A question sign-out is waiting on, while it is. */
	type SignOutQuestion = { reason: HoldReason } | { reason: 'accountChanged'; name: string };
	let signOutQuestion = $state<SignOutQuestion | undefined>();
	let answerQuestion: ((proceed?: boolean) => void) | undefined;

	// The outstanding entries can change in another tab. A late save
	// withdraws only an obsolete unsaved-work question, never grants consent.
	$effect.pre(() => {
		if (signOutQuestion?.reason === 'unsaved' && !work.leavingLosesInput) answerQuestion?.(false);
	});

	function clearSessionFeedback() {
		feedback.reset();
		if (signOutPhase === 'preparing') signOutPhase = 'interrupted';
		// Retire the old session's question. A user choosing "Keep waiting"
		// answers false, which would start another wait for the old work.
		answerQuestion?.();
	}

	function askSignOut(question: SignOutQuestion): Promise<boolean | undefined> {
		answerQuestion?.();
		if (!currentTarget()) return Promise.resolve(undefined);
		return new Promise((settle) => {
			signOutQuestion = question;
			answerQuestion = (proceed) => {
				signOutQuestion = undefined;
				answerQuestion = undefined;
				settle(proceed);
			};
		});
	}

	/**
	 * Wait for the work coordinator to leave its work. After `stallAfter` the
	 * user may sign out anyway; if the coordinator reports unsaved or unknown
	 * work, the user decides. `true` to proceed with the sign-out.
	 */
	async function readyToSignOut(target: SignOutTarget): Promise<boolean> {
		const epoch = identity.epoch;
		const prepared = sessionGuard.prepareSessionChange();
		let result: GuardResult | undefined;
		while (!result) {
			const waited = await within(prepared, stallAfter);
			if (identity.epoch !== epoch || owner !== target.owner) {
				// The old work question no longer applies. Only a different account
				// can continue, through the named confirmation in signOut.
				const current = await settledTarget();
				return !!current && current.owner !== target.owner;
			}
			if (waited.settled) {
				result = waited.value;
				break;
			}
			const choice = await Promise.race([askSignOut({ reason: 'stalled' }), prepared]);
			if (choice === undefined) return false;
			if (choice === true) return true;
			if (choice !== false) {
				// The work settled while the question was open: it no longer applies.
				answerQuestion?.(false);
				result = choice;
			}
		}
		return result.ok || (await askSignOut({ reason: result.reason })) === true;
	}

	const questionCopy = $derived.by(() => {
		const question = signOutQuestion;
		if (!question) return undefined;
		if (question.reason === 'accountChanged') {
			const copy = shell.signOutChanged;
			return {
				title: copy.title(question.name),
				body: copy.body(question.name),
				stay: copy.stay,
				proceed: copy.proceed(question.name)
			};
		}
		const copy = shell.signOutHold[question.reason];
		return {
			title: shell.signOutHold.title,
			body: copy.body,
			stay: copy.stay,
			proceed: shell.signOutHold.anyway
		};
	});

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
		// A direct link contains the overlay in page.url itself. Replace that
		// route too so later navigation cannot restore a dismissed query.
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		else void goto(withOverlay(shownUrl, undefined), { replace: true, reset: false });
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
		sessionChanged,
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

<svelte:head>
	{#if shellTitle}<title>{shellTitle}</title>{/if}
</svelte:head>

<!-- Device cleanup and outstanding reservations can outlive the work route. -->
<svelte:window
	onpagehide={() => work.pageHidden()}
	onpageshow={(event: PageTransitionEvent) => {
		if (event.persisted) void work.pageRestored();
	}}
/>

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
			{#key owner}
				{@render children()}
			{/key}
		{:else if identity.uncertain && identity.epoch !== deniedEpoch}
			<SessionCheck failed={sessionQuery.isError} retry={() => sessionQuery.refetch()} />
		{:else if (sessionQuery.isError && !session) || (need.kind === 'dataset' && signedIn && !catalog && catalogQuery.isError)}
			{@const failure = session ? catalogCopy.failed : workCopy.unreachable}
			<div class="p-6">
				<OutcomeNotice state="danger" urgent title={failure.title} body={failure.body}>
					{#snippet actions()}
						<Button onclick={() => (session ? catalogQuery.refetch() : sessionQuery.refetch())}>
							{workCopy.retry}
						</Button>
					{/snippet}
				</OutcomeNotice>
			</div>
		{:else if identity.uncertain || (need.kind === 'dataset' && signedIn && !catalog)}
			<p class="p-6" role="status">
				{identity.uncertain ? shell.sessionCheck.title : catalogCopy.loading}
			</p>
		{:else if closingWork && routeKind(page.route.id) && access.kind === 'allowed'}
			<p class="p-6" role="status">{shell.signingOut}</p>
		{:else if access.kind === 'allowed'}
			{#key owner}
				{@render children()}
			{/key}
		{:else if access.kind === 'noDataset' || access.kind === 'noRole' || access.kind === 'notCreator'}
			<AccessNotice {access} />
		{/if}
		<!-- `checking` and `signIn` render nothing: the ground stays still until the answer. -->
	</main>
</div>

{#if signedIn}
	{#key owner}
		<OverlayHost {overlay} onclose={closeOverlay} {returnFocus}>
			{#snippet settings()}
				<SettingsPanel
					failed={preferencesQuery.isError}
					retry={() => void preferencesQuery.refetch()}
				/>
			{/snippet}
		</OverlayHost>
		<CommandSearch />
	{/key}
{/if}

{#if questionCopy}
	<Dialog
		bind:open={() => !!signOutQuestion, (open) => !open && answerQuestion?.(false)}
		title={questionCopy.title}
		description={questionCopy.body}
		initialFocus={() => stay}
	>
		{#snippet footer()}
			<Button bind:ref={stay} onclick={() => answerQuestion?.(false)}>{questionCopy.stay}</Button>
			<Button variant="dangerFilled" onclick={() => answerQuestion?.(true)}>
				{questionCopy.proceed}
			</Button>
		{/snippet}
	</Dialog>
{/if}
