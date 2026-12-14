<script lang="ts">
	import { Popover } from 'bits-ui';
	import { rampOrder, type CompletionCounts } from '#lib/design/completion.js';
	import { formatCount, stats, ui } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import * as Pop from '#lib/components/ui/popover/index.js';
	import RampSwatch from './RampSwatch.svelte';

	/**
	 * The touchline: a 4 px completeness rail under the app bar on Annotate,
	 * Review and Inspect. The five ramp segments share the width with
	 * unreadable histories and images with no enabled workflows.
	 * One focusable button with a 44 px hit area opens the counts.
	 */
	let {
		counts,
		updating = false,
		unavailable = false,
		progressHref,
		onprogress,
		class: className
	}: {
		counts: CompletionCounts;
		/** The read model is rebuilding: keep the last widths, say so in the popover. */
		updating?: boolean;
		unavailable?: boolean;
		progressHref: string;
		onprogress?: (trigger: HTMLElement | null) => void;
		class?: string;
	} = $props();

	const notice = $derived(
		unavailable ? stats.progress.unavailable.title : updating ? ui.progress.updating : undefined
	);
	const levels = $derived(
		([...rampOrder, 'unknown', 'unconfigured'] as const).filter(
			(key) => (key !== 'unknown' && key !== 'unconfigured') || counts[key] > 0
		)
	);
	const labels = {
		...ui.progress.segments,
		unknown: stats.progress.buckets.unknown,
		unconfigured: stats.progress.buckets.unconfigured
	};
	let open = $state(false);
	let trigger = $state<HTMLButtonElement | null>(null);

	let details = $state<HTMLDivElement>();

	/** Keep the focused link in view while paging through the counts on short screens. */
	function pageCounts(event: KeyboardEvent) {
		if (!details || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		if (event.key !== 'PageDown' && event.key !== 'PageUp') return;
		event.preventDefault();
		details.scrollTop += (event.key === 'PageDown' ? 1 : -1) * details.clientHeight;
	}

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
		aria-label={ui.progress.label(counts.done0, counts.indexed, notice)}
		class={cn(
			'group relative block h-1 w-full shrink-0 cursor-pointer bg-lb-ground focus-visible:outline-offset-3',
			// The hit area reaches 44 px, overlapping the bar below it.
			'after:absolute after:inset-x-0 after:-top-1.5 after:-bottom-[2.375rem] after:content-[""]',
			className
		)}
		data-testid="touchline"
	>
		<span class="flex h-1 w-full gap-0.5" aria-hidden="true">
			{#each levels as key (key)}
				{#if counts[key] > 0}
					<span
						class={cn(
							'block h-1 min-w-0.5 transition-[flex-grow] duration-(--lb-dur-rail) ease-lb',
							key === 'done0' && 'bg-lb-done-0',
							key === 'done1' && 'bg-lb-done-1',
							key === 'done2' && 'bg-lb-done-2',
							key === 'done3' && 'bg-lb-done-3 shadow-[inset_0_0_0_1px_var(--lb-edge)]',
							key === 'out' && 'hatch',
							key === 'unknown' && 'dotted-unknown',
							key === 'unconfigured' && 'bg-lb-sunken'
						)}
						style:flex-grow={counts[key]}
						data-segment={key}
					></span>
				{/if}
			{/each}
		</span>
	</Popover.Trigger>
	<Pop.Content
		align="start"
		class="flex max-h-(--bits-popover-content-available-height) flex-col gap-3 p-[min(1rem,16px)] wrap-anywhere"
	>
		<div bind:this={details} class="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain">
			<div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
				<h2 class="text-lg font-semibold">{ui.progress.heading}</h2>
				{#if notice}
					<p class="text-sm text-lb-muted" role="status">
						{notice}
					</p>
				{/if}
			</div>
			<p class="text-sm text-lb-muted">{ui.progress.summary(counts.done0, counts.indexed)}</p>
			<ul class="flex flex-col gap-1.5 text-sm">
				{#each levels as key (key)}
					<li class="flex items-center gap-2">
						<RampSwatch level={key} />
						<span>{labels[key]}</span>
						<b class="ml-auto font-bold" data-count>{formatCount(counts[key])}</b>
					</li>
				{/each}
			</ul>
		</div>
		<a
			href={progressHref}
			onclick={openProgress}
			onkeydown={pageCounts}
			class="inline-flex min-h-11 shrink-0 items-center self-start font-semibold text-lb-signal underline underline-offset-4 hover:text-lb-signal-hover"
		>
			{ui.progress.open}
		</a>
	</Pop.Content>
</Popover.Root>
