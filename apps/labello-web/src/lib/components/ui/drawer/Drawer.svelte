<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Dialog } from 'bits-ui';
	import XIcon from '@lucide/svelte/icons/x';
	import type { ActionId } from '#lib/actions/catalog.js';
	import { ui } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import { buttonVariants } from '#lib/components/ui/button/variants.js';

	/**
	 * Workflow (left) and Inspector (right) on Medium and Compact: a modal sheet
	 * over a scrim. Escape, a scrim tap or the drawer's own toggle key closes it,
	 * and focus returns to the toggle. The heading repeats the toggle's name.
	 */
	let {
		open = $bindable(false),
		side,
		title,
		toggleAction,
		returnFocus,
		children
	}: {
		open?: boolean;
		side: 'left' | 'right';
		title: string;
		/** The toggle's catalogue action: the one shortcut the open drawer accepts. */
		toggleAction?: ActionId;
		returnFocus?: () => HTMLElement | null | undefined;
		children: Snippet;
	} = $props();
</script>

<Dialog.Root bind:open>
	<Dialog.Portal>
		<Dialog.Overlay
			class="motion-fade fixed inset-0 z-40 bg-lb-scrim data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0"
		/>
		<Dialog.Content
			data-shortcut-scope={toggleAction ?? ''}
			data-side={side}
			onCloseAutoFocus={(event) => {
				const target = returnFocus?.();
				if (target) {
					event.preventDefault();
					target.focus();
				}
			}}
			class={cn(
				'fixed inset-y-0 z-50 flex w-[min(22.5rem,88vw)] flex-col bg-lb-surface text-lb-ink shadow-sheet duration-(--lb-dur-3) ease-lb outline-none data-[state=closed]:animate-out data-[state=open]:animate-in',
				side === 'left'
					? 'left-0 rounded-r-sheet pl-[env(safe-area-inset-left)] data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left'
					: 'right-0 rounded-l-sheet pr-[env(safe-area-inset-right)] data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right'
			)}
		>
			<div class="flex min-h-13 items-center justify-between gap-2 py-1 pr-2 pl-4">
				<Dialog.Title class="text-lg font-semibold">{title}</Dialog.Title>
				<Dialog.Close
					class={buttonVariants({ variant: 'quiet', size: 'icon' })}
					aria-label={ui.close}
				>
					<XIcon class="size-5" strokeWidth={1.75} aria-hidden="true" />
				</Dialog.Close>
			</div>
			<div class="min-h-0 flex-1 overflow-y-auto">{@render children()}</div>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
