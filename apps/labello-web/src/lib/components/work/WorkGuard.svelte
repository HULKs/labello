<script lang="ts">
	import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
	import { work as copy } from '#lib/strings/en.js';
	import { ConfirmDialog } from '#lib/components/ui/dialog/index.js';
	import type { WorkCoordinator, WorkflowSelection } from '#lib/work/coordinator.svelte.js';
	import { sameSelection } from '#lib/work/coordinator.svelte.js';
	import { workflowFromRoute } from '#lib/work/route.js';

	/**
	 * Pending navigation and the unload barrier (decision 13, CST-10/20).
	 *
	 * Leaving the workflow waits until the in-flight command answers and the
	 * latest edit reaches the server, then continues to where the user was
	 * going. Leaving gives the lease up, so it asks first while anything is
	 * unresolved: an edit the server lacks, an open conflict choice (even one
	 * dismissed with Escape), or an entry not yet copied or discarded
	 * (`leavingLosesInput`). Closing or reloading the tab warns only for input
	 * not yet saved on this device. Once the page goes, the items reserved ahead
	 * are released; `pageshow` fills the queue again if it comes back.
	 */
	let { work, selection }: { work: WorkCoordinator; selection: WorkflowSelection | undefined } =
		$props();

	let waiting = $state(false);
	let asking = $state(false);
	/** Nothing is saved nowhere; what would be left is on this device or awaits a choice. */
	let pending = $state(false);
	let held: { url: URL; delta: number | undefined } | undefined;
	let bypass = false;

	function proceed(target: { url: URL; delta: number | undefined }) {
		bypass = true;
		if (target.delta) history.go(target.delta);
		// The destination SvelteKit already resolved for the navigation this guard held.
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		else void goto(target.url);
	}

	beforeNavigate((navigation) => {
		if (bypass) return;
		if (navigation.willUnload) {
			// The browser asks the user; nothing can be awaited here.
			if (work.hasUnsavedInput) navigation.cancel();
			return;
		}
		const to = navigation.to;
		if (!to || !selection) return;
		if (sameSelection(selection, workflowFromRoute(to.route.id, to.params ?? {}, to.url))) return;
		if (!work.busy && !work.leavingLosesInput) return;
		navigation.cancel();
		if (waiting || asking) return;
		const target = {
			url: to.url,
			delta: navigation.type === 'popstate' ? navigation.delta : undefined
		};
		waiting = true;
		void work.settle(undefined, 'leave').then((saved) => {
			pending = !work.hasUnsavedInput;
			waiting = false;
			if (saved) {
				proceed(target);
			} else {
				held = target;
				asking = true;
			}
		});
	});

	afterNavigate(() => (bypass = false));
</script>

<svelte:window
	onpagehide={() => work.pageHidden()}
	onpageshow={(event: PageTransitionEvent) => {
		if (event.persisted) void work.pageRestored();
	}}
/>

{#if waiting}
	<p class="text-sm text-lb-muted" role="status" data-testid="leaving-status">
		{copy.leaving.waiting}
	</p>
{/if}

<ConfirmDialog
	bind:open={asking}
	title={copy.leaving.title}
	description={pending ? copy.leaving.pending : copy.leaving.body}
	cancelLabel={copy.leaving.stay}
	confirmLabel={copy.leaving.leave}
	onConfirm={() => {
		const target = held;
		held = undefined;
		if (target) proceed(target);
	}}
/>
