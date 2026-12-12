<script lang="ts">
	import Flame from '@lucide/svelte/icons/flame';
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi } from '#lib/app-context.js';
	import { failureOf, statusOf, unwrap } from '#lib/api/errors.js';
	import { queryKeys } from '#lib/query.js';
	import { untilUtcMidnight } from '#lib/stats/activity.js';
	import { formatUtc } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	let {
		userId,
		datasetId,
		name,
		compact = false,
		onstatistics
	}: {
		userId: string;
		datasetId: string;
		name: string;
		compact?: boolean;
		onstatistics: (event: MouseEvent) => void;
	} = $props();
	const api = useApi();
	const query = createQuery(() => ({
		queryKey: [...queryKeys.dataset(userId, datasetId), 'header'],
		queryFn: async ({ signal }) => unwrap(await api.stats.header(datasetId, signal)),
		refetchOnWindowFocus: true,
		gcTime: 0
	}));
	const sample = $derived(
		![401, 403, 404].includes(statusOf(failureOf(query.error)) ?? 0) &&
			query.data?.datasetId === datasetId &&
			query.data?.userId === userId
			? query.data
			: undefined
	);
	let expiredDay = $state('');
	$effect(() => {
		const time = Date.parse(sample?.sampledAt ?? '');
		if (!Number.isFinite(time) || !sample?.serverDay) return;
		const day = sample.serverDay;
		const timer = setTimeout(
			() => {
				expiredDay = day;
				void query.refetch();
			},
			Math.max(1000, untilUtcMidnight(new Date(time)) - (Date.now() - query.dataUpdatedAt))
		);
		return () => clearTimeout(timer);
	});
	const valid = $derived(
		sample &&
			sample.serverDay &&
			sample.serverDay !== expiredDay &&
			Number.isFinite(Date.parse(sample.sampledAt)) &&
			sample.streakDays != null &&
			sample.confirmedAnnotationItems != null &&
			sample.confirmedReviewItems != null &&
			sample.annotationGoal != null &&
			sample.reviewGoal != null
			? sample
			: undefined
	);
	const lit = $derived(
		!!valid &&
			(valid.confirmedAnnotationItems! >= valid.annotationGoal! ||
				valid.confirmedReviewItems! >= valid.reviewGoal!)
	);
	let previousLit: boolean | undefined;
	let pulse = $state(false);
	$effect(() => {
		const current = valid ? lit : undefined;
		pulse = previousLit === false && current === true;
		previousLit = current;
	});
	const details = $derived(
		valid
			? `${name} · ${valid.streakDays} day streak · ${valid.confirmedAnnotationItems}/${valid.annotationGoal} annotation items · ${valid.confirmedReviewItems}/${valid.reviewGoal} review items · Flame ${lit ? 'lit' : 'unlit'} · ${valid.serverDay} UTC · ${query.isError ? 'Last available sample' : 'Updated'} ${formatUtc(valid.sampledAt)}`
			: query.isPending
				? 'Checking workspace streak…'
				: 'Workspace streak unavailable'
	);
</script>

<Button
	variant="quiet"
	size="sm"
	class={compact
		? 'h-auto min-h-11 w-full justify-start py-2 text-left whitespace-normal'
		: 'h-11 gap-1 px-2 max-lg:hidden'}
	title={details}
	aria-label={details + ' · Open statistics'}
	onclick={onstatistics}
>
	<Flame
		aria-hidden="true"
		class={[
			'size-4',
			lit ? 'fill-current text-lb-warning' : 'text-lb-muted',
			pulse && 'motion-safe:animate-[pulse_500ms_ease-out_1]'
		]
			.filter(Boolean)
			.join(' ')}
	/>
	{compact ? details : valid ? valid.streakDays + ' d' : '—'}
</Button>
