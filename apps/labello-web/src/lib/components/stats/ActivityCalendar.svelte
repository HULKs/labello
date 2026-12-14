<script lang="ts">
	import type { Series } from '#lib/stats/history.js';
	import { formatCount, stats as copy } from '#lib/strings/en.js';
	import DayPicker from './DayPicker.svelte';
	let { entries, start, end }: { entries: Series['days']; start: string; end: string } = $props();
	const labeled = $derived(entries.reduce((n, d) => n + d.daily.labeled, 0));
	const reviewed = $derived(entries.reduce((n, d) => n + d.daily.reviewed, 0));
	const total = $derived(labeled + reviewed);
	const peak = $derived(Math.max(1, ...entries.map((d) => d.daily.labeled + d.daily.reviewed)));
	function inspect(event: PointerEvent & { currentTarget: HTMLDivElement }) {
		const box = event.currentTarget.getBoundingClientRect();
		const position = Math.floor(((event.clientX - box.left) * entries.length) / box.width);
		day = entries[Math.min(entries.length - 1, Math.max(0, position))]?.daily.day ?? end;
	}
	const years = $derived([...new Set(entries.map((d) => d.daily.day.slice(0, 4)))]);
	let day = $derived(end);
	const selected = $derived(entries.find((d) => d.daily.day === day)?.daily);
	const month = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' });
	const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
	const opacity = [0.1, 0.3, 0.55, 0.75, 1];
	function mondayOffset(day: string) {
		return (new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7;
	}
</script>

<section aria-label="UTC activity calendar" class="grid min-w-0 grid-cols-1 gap-3">
	<div class="flex flex-wrap items-baseline justify-between gap-2">
		<h3 class="text-lg font-bold">{copy.activity.chart}</h3>
		{#if entries.length === 1 || !total}<span class="text-sm text-lb-muted">
				{start}{#if end !== start}
					– {end}{/if} UTC
			</span>{/if}
	</div>
	<ul class="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm" aria-label={copy.activity.chart}>
		<li class="flex items-baseline gap-2 max-sm:basis-full">
			<strong class="text-xl">{copy.activity.confirmedItems(total)}</strong>
		</li>
		<li class="flex items-center gap-2">
			<span class="size-3 rounded-[2px] bg-lb-done-0" aria-hidden="true"></span>{copy.activity
				.legendLabeled} <b>{formatCount(labeled)}</b>
		</li>
		<li class="flex items-center gap-2">
			<span class="size-3 rounded-[2px] bg-lb-review" aria-hidden="true"></span>{copy.activity
				.legendReviewed} <b>{formatCount(reviewed)}</b>
		</li>
	</ul>
	{#if !total}<p class="text-sm text-lb-muted">{copy.activity.empty}</p>
	{:else if entries.length > 1}
		<div class="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-xs text-lb-muted">
			<div aria-hidden="true" class="flex flex-col justify-between text-right">
				<span>{formatCount(peak)}</span><span>0</span>
			</div>
			<div
				role="presentation"
				class="relative cursor-crosshair"
				onpointermove={inspect}
				onpointerdown={inspect}
			>
				<svg
					role="img"
					aria-label={copy.activity.chartLabel(labeled, reviewed, entries.length)}
					viewBox="0 0 {entries.length * 10} 100"
					preserveAspectRatio="none"
					class="block h-32 w-full"
				>
					{#each [2, 50, 98] as y (y)}
						<line
							x1="0"
							x2={entries.length * 10}
							y1={y}
							y2={y}
							stroke="var(--lb-rule)"
							vector-effect="non-scaling-stroke"
						/>
					{/each}
					{#each entries as { daily }, i (daily.day)}
						{@const height = (daily.labeled * 96) / peak}
						{@const review = (daily.reviewed * 96) / peak}
						{#if height}<rect
								x={i * 10 + 2}
								y={98 - height}
								width="6"
								{height}
								fill="var(--lb-done-0)"
							/>{/if}
						{#if review}<rect
								x={i * 10 + 2}
								y={98 - height - review}
								width="6"
								height={review}
								fill="var(--lb-state-review)"
							/>{/if}
					{/each}
				</svg>
				<span
					aria-hidden="true"
					class="pointer-events-none absolute inset-y-0 min-w-px bg-lb-signal/20 outline outline-lb-signal"
					style:left={(100 * entries.findIndex((d) => d.daily.day === day)) / entries.length + '%'}
					style:width={100 / entries.length + '%'}
				></span>
			</div>
			<div aria-hidden="true" class="col-start-2 flex justify-between font-mono">
				<span>{start}</span><span>UTC</span><span>{end}</span>
			</div>
		</div>
	{/if}
	<div class="flex flex-wrap items-center justify-between gap-2">
		<DayPicker {start} {end} bind:day label={copy.activity.inspectDay} />
		{#if selected}<p class="text-sm font-semibold">
				{copy.activity.confirmedItems(selected.labeled + selected.reviewed)} · {formatCount(
					selected.labeled
				)} labeled · {formatCount(selected.reviewed)} reviewed
			</p>{/if}
	</div>
	<details open={entries.length > 31} class="min-w-0">
		<summary class="min-h-11 cursor-pointer content-center font-semibold">
			{copy.activity.calendar}
		</summary>
		{#each years as y (y)}
			{@const annual = entries.filter((d) => d.daily.day.startsWith(y))}
			{@const offset = mondayOffset(annual[0]?.daily.day ?? start)}
			<div role="region" aria-label={y + ' UTC'} class="min-w-0 overflow-x-auto">
				<div
					class="w-max p-1"
					role="img"
					aria-label={'Daily confirmed items in ' +
						y +
						', Monday first. Use the date picker for exact counts.'}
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
										class="size-3 cursor-crosshair rounded-[2px] {day === daily.day
											? 'outline-2 outline-lb-ink'
											: ''}"
										role="presentation"
										onpointerenter={() => (day = daily.day)}
										onpointerdown={() => (day = daily.day)}
										style:background="color-mix(in srgb,var(--lb-signal) {(opacity[activityLevel] ??
											0) * 100}%, transparent)"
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
			</div>{/each}
		<div
			class="flex items-center gap-1 text-xs text-lb-muted"
			aria-label="Daily activity intensity from zero to highest"
		>
			Less {#each opacity as o (o)}<span class="size-3 rounded-[2px] bg-lb-signal" style:opacity={o}
				></span>{/each} More
		</div>
	</details>
</section>
