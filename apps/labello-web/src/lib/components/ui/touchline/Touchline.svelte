<script lang="ts">
	import { Popover } from 'bits-ui';
	import { rampOrder, type CompletionCounts } from '#lib/design/completion.js';
	import { formatCount, ui } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import * as Pop from '#lib/components/ui/popover/index.js';
	import RampSwatch from './RampSwatch.svelte';

	/**
	 * The touchline: a 4 px completeness rail under the app bar on Annotate,
	 * Review and Inspect. Five segments in ramp order, widths proportional to
	 * image counts. One focusable button with a 44 px hit area opens the counts.
	 */
	let {
		counts,
		updating = false,
		progressHref,
		onprogress,
		class: className
	}: {
		counts: CompletionCounts;
		/** The read model is rebuilding: keep the last widths, say so in the popover. */
		updating?: boolean;
		progressHref: string;
		onprogress?: (trigger: HTMLElement | null) => void;
		class?: string;
	} = $props();

	const total = $derived(rampOrder.reduce((sum, key) => sum + counts[key], 0));
	let open = $state(false);
	let trigger = $state<HTMLButtonElement | null>(null);

	function openProgress(event: MouseEvent) {
		if (
			!onprogress ||
			event.button !== 0 ||
			event.metaKey ||
			event.ctrlKey ||
			event.shiftKey ||
			event.altKey
		)
			return;
		event.preventDefault();
		open = false;
		onprogress(trigger);
	}
</script>

<Popover.Root bind:open>
	<Popover.Trigger
		bind:ref={trigger}
		aria-label={ui.progress.label(counts.done0, total)}
		class={cn(
			'group relative block h-1 w-full shrink-0 cursor-pointer bg-lb-ground focus-visible:outline-offset-3',
			// The hit area reaches 44 px, overlapping the bar below it.
			'after:absolute after:inset-x-0 after:-top-1.5 after:-bottom-[2.375rem] after:content-[""]',
			className
		)}
		data-testid="touchline"
	>
		<span class="flex h-1 w-full gap-0.5" aria-hidden="true">
			{#each rampOrder as key (key)}
				{#if counts[key] > 0}
					<span
						class={cn(
							'block h-1 min-w-0.5 transition-[flex-grow] duration-(--lb-dur-rail) ease-lb',
							key === 'done0' && 'bg-lb-done-0',
							key === 'done1' && 'bg-lb-done-1',
							key === 'done2' && 'bg-lb-done-2',
							key === 'done3' && 'bg-lb-done-3 shadow-[inset_0_0_0_1px_var(--lb-edge)]',
							key === 'out' && 'hatch'
						)}
						style:flex-grow={counts[key]}
						data-segment={key}
					></span>
				{/if}
			{/each}
		</span>
	</Popover.Trigger>
	<Pop.Content align="start" class="flex flex-col gap-3">
		<div class="flex items-baseline justify-between gap-3">
			<h2 class="text-lg font-semibold">{ui.progress.heading}</h2>
			{#if updating}<p class="text-sm text-lb-muted" role="status">{ui.progress.updating}</p>{/if}
		</div>
		<p class="text-sm text-lb-muted">{ui.progress.summary(counts.done0, total)}</p>
		<ul class="flex flex-col gap-1.5 text-sm">
			{#each rampOrder as key (key)}
				<li class="flex items-center gap-2">
					<RampSwatch level={key} />
					<span>{ui.progress.segments[key]}</span>
					<b class="ml-auto font-bold" data-count>{formatCount(counts[key])}</b>
				</li>
			{/each}
		</ul>
		<a
			href={progressHref}
			onclick={openProgress}
			class="inline-flex h-11 items-center self-start font-semibold text-lb-signal underline underline-offset-4 hover:text-lb-signal-hover"
		>
			{ui.progress.open}
		</a>
	</Pop.Content>
</Popover.Root>
