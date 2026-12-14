<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Dialog } from 'bits-ui';
	import { cn } from '#lib/utils.js';

	/**
	 * Only blocking decisions are dialogs: transition guard, draft recovery,
	 * destructive confirmation, discarding staged changes. Escape reaches the
	 * topmost one first; focus is trapped and returns to the invoker.
	 */
	let {
		open = $bindable(false),
		title,
		description,
		initialFocus,
		returnFocus,
		class: className,
		children,
		footer
	}: {
		open?: boolean;
		/** States the decision as a question. */
		title: string;
		/** The consequence in one or two sentences. */
		description?: string;
		/** The control that takes focus on open: the least destructive action. */
		initialFocus?: () => HTMLElement | null | undefined;
		/** Where focus goes on close when no trigger opened the dialog. */
		returnFocus?: () => HTMLElement | null | undefined;
		class?: string;
		children?: Snippet;
		/** Buttons, right-aligned, primary last. */
		footer?: Snippet;
	} = $props();
</script>

<Dialog.Root bind:open>
	<Dialog.Portal>
		<Dialog.Overlay
			class="motion-fade fixed inset-0 z-40 bg-lb-scrim data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0"
		/>
		<Dialog.Content
			onOpenAutoFocus={(event) => {
				const target = initialFocus?.();
				if (target) {
					event.preventDefault();
					target.focus();
				}
			}}
			onCloseAutoFocus={(event) => {
				const target = returnFocus?.();
				if (target) {
					event.preventDefault();
					target.focus();
				}
			}}
			class={cn(
				'fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-[32rem] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-sheet bg-lb-surface p-6 text-lb-ink shadow-sheet duration-(--lb-dur-3) ease-lb outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98]',
				className
			)}
		>
			<Dialog.Title class="text-xl font-bold text-balance">{title}</Dialog.Title>
			{#if description}
				<Dialog.Description class="text-base text-lb-muted">{description}</Dialog.Description>
			{/if}
			{@render children?.()}
			{#if footer}
				<div class="mt-2 flex flex-wrap justify-end gap-3">{@render footer()}</div>
			{/if}
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
