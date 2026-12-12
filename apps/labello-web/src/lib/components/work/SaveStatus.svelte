<script lang="ts">
	import { StateGlyph, type GlyphState } from '#lib/components/ui/state/index.js';
	import { work as copy } from '#lib/strings/en.js';
	import { saveState, type DraftState, type SaveState } from '#lib/work/coordinator.svelte.js';

	/**
	 * The strongest true statement about the current edits (CST-10/20):
	 * "Saved on this device" only after the IndexedDB commit, "Saved to server"
	 * only after the server acknowledged the latest edit. Never optimistic.
	 * Not a live region: failures are announced once by the coordinator.
	 */
	let { draft }: { draft: DraftState | undefined } = $props();

	const glyphs: Record<Exclude<SaveState, 'clean'>, GlyphState> = {
		deviceSaving: 'progress',
		device: 'saved',
		server: 'saved',
		deviceFailed: 'warning',
		unprotected: 'warning'
	};

	const state = $derived(saveState(draft));
	const sending = $derived(
		draft?.serverStatus === 'saving' && (state === 'device' || state === 'unprotected')
	);
</script>

{#if state !== 'clean'}
	<span
		class={state === 'deviceFailed' || state === 'unprotected'
			? 'inline-flex items-center gap-1.5 text-sm whitespace-nowrap text-lb-muted'
			: 'sr-only'}
		data-testid="save-status"
		data-save-state={state}
	>
		<StateGlyph state={glyphs[state]} class="size-4" />
		<span>{copy.save[state]}</span>
		{#if sending}
			<span class="sr-only">, </span><span class="sr-only">
				{copy.save.serverSaving}
			</span>
		{/if}
	</span>
{/if}
