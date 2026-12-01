<script lang="ts">
	import { resolve } from '$app/paths';
	import { useShell } from '#lib/app-context.js';
	import { update as copy } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { StateGlyph } from '#lib/components/ui/state/index.js';

	/**
	 * The managed reload (AUTH-32). While it waits for the save barrier it says
	 * why; if this tab already reloaded for this build it offers the reload by
	 * hand instead of looping.
	 */
	const shell = useShell();
	const state = $derived(shell.update.state);
	const message = $derived.by(() => {
		if (state.kind === 'blocked') return copy.blocked;
		if (state.kind === 'waiting' || state.kind === 'reloading') {
			return state.kind === 'waiting' && state.reason === 'unsaved'
				? copy.waitingUnsaved
				: copy.waiting;
		}
		return undefined;
	});
</script>

<div role="status" aria-live="polite" class="contents">
	{#if message}
		<div
			class="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-lb-rule bg-lb-surface px-4 py-2.5"
			data-testid="update-notice"
			data-update-state={state.kind}
		>
			<span class="flex min-w-0 flex-1 items-center gap-3">
				<StateGlyph state={state.kind === 'blocked' ? 'warning' : 'progress'} />
				<span class="text-sm text-lb-ink">{message}</span>
			</span>
			<span class="flex items-center gap-2">
				<Button variant="link" size="sm" href={resolve('/about')}>{copy.details}</Button>
				{#if state.kind === 'blocked'}
					<Button size="sm" onclick={() => shell.update.reloadNow()}>{copy.reloadNow}</Button>
				{/if}
			</span>
		</div>
	{/if}
</div>
