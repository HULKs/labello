<script lang="ts">
	import { cn } from '#lib/utils.js';
	import { inspect as copy } from '#lib/strings/en.js';
	let {
		shared,
		railWidth,
		value,
		max,
		label,
		stops,
		onseek
	}: {
		shared: boolean;
		railWidth: number;
		value: number;
		max: number;
		label?: string;
		stops: number[];
		onseek: (index: number) => void;
	} = $props();
	// Consume only touches on the rail. A native fling after a fast drag can
	// otherwise swallow the first tap on the destination thumbnail.
	function captureTouch(node: HTMLElement) {
		const controller = new AbortController();
		for (const type of ['touchstart', 'touchmove', 'touchend']) {
			node.addEventListener(
				type,
				(event) => {
					if (event.cancelable) event.preventDefault();
				},
				{
					passive: false,
					signal: controller.signal
				}
			);
		}
		return () => controller.abort();
	}
	let dragging = $state(false);
	const position = $derived(copy.positionOf(value, max));
	const progress = $derived((value - 1) / Math.max(1, max - 1));
	function move(event: PointerEvent) {
		const track = event.currentTarget as HTMLElement;
		const box = track.getBoundingClientRect();
		const fraction = Math.min(
			1,
			Math.max(0, (event.clientY - box.top - 22) / Math.max(1, box.height - 44))
		);
		onseek(Math.round(fraction * (max - 1)));
	}
	function keys(event: KeyboardEvent) {
		const step = Math.max(1, Math.floor(max / 20));
		const commands: Record<string, number> = {
			Home: 1,
			End: max,
			ArrowUp: value - 1,
			ArrowDown: value + 1,
			ArrowLeft: value - 1,
			ArrowRight: value + 1,
			PageUp: value - step,
			PageDown: value + step
		};
		const next = commands[event.key];
		if (next === undefined) return;
		event.preventDefault();
		event.stopPropagation();
		onseek(Math.max(1, Math.min(max, next)) - 1);
	}
</script>

<div
	{@attach captureTouch}
	role="slider"
	style:width="{railWidth}px"
	aria-orientation="vertical"
	aria-label={copy.position}
	aria-valuemin={1}
	aria-valuemax={max}
	aria-valuenow={value}
	aria-valuetext={label ? label + ' ' + position : position}
	tabindex="0"
	onkeydown={keys}
	onpointerdown={(e) => {
		if (e.button !== 0) return;
		e.currentTarget.setPointerCapture(e.pointerId);
		dragging = true;
		move(e);
	}}
	onpointermove={(e) => {
		if (dragging && e.currentTarget.hasPointerCapture(e.pointerId)) move(e);
	}}
	onlostpointercapture={() => (dragging = false)}
	class={cn(
		'group absolute bottom-0 z-10 cursor-ns-resize touch-none select-none focus-visible:outline-offset-[-3px]',
		shared ? 'top-11 left-full' : 'top-0 right-0'
	)}
>
	<div class="absolute inset-y-[22px] left-1/2 w-px -translate-x-1/2 bg-lb-rule">
		{#each stops as stop (stop)}
			<span style:top="{stop * 100}%" class="absolute left-1/2 h-px w-2 -translate-x-1/2 bg-lb-edge"
			></span>
		{/each}
		<div
			style:top="{progress * 100}%"
			class="absolute -left-px h-8 w-[3px] -translate-y-1/2 rounded-full bg-lb-signal group-hover:ring-1 group-hover:ring-lb-signal"
		>
			<span
				class="pointer-events-none absolute top-1/2 right-6 -translate-y-1/2 rounded-control border border-lb-edge bg-lb-surface px-3 py-1 text-sm font-semibold whitespace-nowrap text-lb-ink shadow-float group-hover:block group-focus-visible:block"
				class:hidden={!dragging}
				aria-hidden="true"
			>
				{#if label}<span class="mr-1">{label}</span>{/if}
				<span class="text-lb-signal tabular-nums">{position}</span>
			</span>
		</div>
	</div>
</div>
