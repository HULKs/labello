<script lang="ts">
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import { Button } from '#lib/components/ui/button/index.js';
	import { addDays } from '#lib/stats/activity.js';
	import { stats } from '#lib/strings/en.js';
	let {
		label,
		start,
		end,
		day = $bindable()
	}: { label: string; start: string; end: string; day: string } = $props();
</script>

<div class="inline-flex max-w-full flex-wrap items-center gap-1">
	<Button
		size="icon"
		aria-label={stats.activity.previousDay}
		disabled={day <= start}
		onclick={() => (day = addDays(day, -1))}
	>
		<ChevronLeft />
	</Button>
	<input
		type="date"
		aria-label={label}
		min={start}
		max={end}
		value={day}
		onchange={(event) => {
			const field = event.currentTarget;
			if (field.value >= start && field.value <= end) day = field.value;
			else field.value = day;
		}}
		class="h-11 min-w-0 rounded-control border border-lb-edge bg-lb-sunken px-2"
	/>
	<Button
		size="icon"
		aria-label={stats.activity.nextDay}
		disabled={day >= end}
		onclick={() => (day = addDays(day, 1))}
	>
		<ChevronRight />
	</Button>
	<span class="ml-1 text-xs text-lb-muted">UTC</span>
</div>
