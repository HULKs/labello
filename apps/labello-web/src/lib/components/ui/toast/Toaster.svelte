<script lang="ts">
	import XIcon from '@lucide/svelte/icons/x';
	import type { Feedback } from '#lib/feedback/feedback.svelte.js';
	import { ui } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { StateGlyph } from '#lib/components/ui/state/index.js';

	/**
	 * Bottom left, above the decision bar, never over the primary button. One
	 * sentence and at most one action. Toasts never take focus; the live regions
	 * announce them, so the list itself is not a live region. Under reduced
	 * motion a toast only fades in; it does not slide.
	 */
	let { feedback, offset = '5rem' }: { feedback: Feedback; offset?: string } = $props();
</script>

{#if feedback.toasts.length}
	<ol
		class="pointer-events-none fixed left-4 z-30 flex max-w-[min(28rem,calc(100vw-2rem))] flex-col gap-2"
		style:bottom={offset}
		aria-label={ui.notifications}
	>
		{#each feedback.toasts as toast (toast.id)}
			<li
				class="motion-fade pointer-events-auto flex animate-in items-center gap-3 rounded-panel bg-popover py-1.5 pr-1.5 pl-3.5 text-sm text-popover-foreground shadow-float duration-(--lb-dur-2) fade-in-0 motion-safe:slide-in-from-bottom-2"
				data-tone={toast.tone}
			>
				{#if toast.tone === 'error'}<StateGlyph state="danger" class="size-4" />{/if}
				<p class="min-w-0 flex-1 py-2">{toast.message}</p>
				{#if toast.action}
					{@const action = toast.action}
					<Button
						size="sm"
						variant="quiet"
						class="text-lb-signal"
						onclick={() => {
							action.run();
							feedback.dismiss(toast.id);
						}}
					>
						{action.label}
					</Button>
				{/if}
				<Button
					size="icon"
					variant="quiet"
					aria-label={ui.dismiss}
					onclick={() => feedback.dismiss(toast.id)}
				>
					<XIcon class="size-4" strokeWidth={1.75} aria-hidden="true" />
				</Button>
			</li>
		{/each}
	</ol>
{/if}
