<script lang="ts">
	import type { StatisticsPeriod } from '#lib/api/contract.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { addDays } from '#lib/stats/activity.js';
	import type { Series } from '#lib/stats/history.js';
	import { stats as copy } from '#lib/strings/en.js';
	let {
		entries,
		period,
		periodTotal,
		start,
		end
	}: {
		entries: Series['days'];
		period: StatisticsPeriod;
		periodTotal: number | null | undefined;
		start: string;
		end: string;
	} = $props();
	const years = $derived([...new Set(entries.map((d) => d.daily.day.slice(0, 4)))]);
	let date = $state('');
	const day = $derived(date >= start && date <= end ? date : end);
	const selected = $derived(entries.find((d) => d.daily.day === day)?.daily);
	const month = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' });
	const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
	const opacity = [0.1, 0.3, 0.55, 0.75, 1];
	function mondayOffset(day: string) {
		return (new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7;
	}
</script>

<section aria-label="UTC activity calendar" class="grid min-w-0 gap-3">
	<h3 class="text-lg font-bold">Activity calendar</h3>
	<p>
		{copy.leaderboard.periods[period]} · {periodTotal == null
			? 'Total unavailable'
			: copy.activity.confirmedItems(periodTotal)}
	</p>
	{#each years as y (y)}
		{@const annual = entries.filter((d) => d.daily.day.startsWith(y))}
		{@const offset = mondayOffset(annual[0]?.daily.day ?? start)}
		<div
			class="min-w-0 overflow-x-auto"
			role="img"
			aria-label={'Daily confirmed items in ' +
				y +
				', Monday first. Exact values in the daily table.'}
		>
			<p class="mb-1 text-sm font-semibold">{y} UTC</p>
			<div class="flex w-max items-end gap-2">
				<div aria-hidden="true" class="grid grid-rows-7 gap-px text-xs text-lb-muted">
					{#each weekdays as w, i (w)}<span class="h-3 leading-3">
							{i % 2 === 0 ? w : ''}
						</span>{/each}
				</div>
				<div>
					<div class="relative h-5 text-xs text-lb-muted">
						{#each annual as d, i (d.daily.day)}{#if d.daily.day.endsWith('-01') && annual.length - i > 10}<span
									class="absolute"
									style:left={Math.floor((i + offset) / 7) * 13 + 'px'}
								>
									{month.format(new Date(d.daily.day + 'T00:00:00Z'))}
								</span>{/if}{/each}
					</div>
					<div class="grid w-max grid-flow-col grid-rows-7 gap-px">
						{#each Array(offset) as _, i (i)}<span></span>{/each}
						{#each annual as { daily, activityLevel } (daily.day)}<span
								class="size-3 rounded-sm bg-lb-signal"
								style:opacity={opacity[activityLevel]}
								title={daily.day +
									' · ' +
									(daily.labeled + daily.reviewed) +
									' confirmed items · ' +
									daily.labeled +
									' labeled · ' +
									daily.reviewed +
									' reviewed'}
							></span>{/each}
					</div>
				</div>
			</div>
		</div>
	{/each}
	<div
		class="flex items-center gap-1 text-xs text-lb-muted"
		aria-label="Daily activity intensity from zero to highest"
	>
		Less {#each opacity as o (o)}<span class="size-3 rounded-sm bg-lb-signal" style:opacity={o}
			></span>{/each} More
	</div>
	<div class="flex flex-wrap items-end gap-2">
		<label class="grid gap-1 text-sm font-semibold">
			Inspect UTC day <input
				type="date"
				min={start}
				max={end}
				value={day}
				onchange={(e) => (date = e.currentTarget.value)}
				class="min-h-11 rounded-control border border-lb-rule bg-lb-raised px-2"
			/>
		</label>
		<Button variant="secondary" disabled={day <= start} onclick={() => (date = addDays(day, -1))}>
			Previous day
		</Button>
		<Button variant="secondary" disabled={day >= end} onclick={() => (date = addDays(day, 1))}>
			Next day
		</Button>
	</div>
	{#if selected}<p>
			{copy.activity.confirmedItems(selected.labeled + selected.reviewed)} · {selected.labeled} labeled
			· {selected.reviewed}
			reviewed
		</p>{/if}
</section>
