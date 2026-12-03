<script lang="ts">
	import { resolve } from '$app/paths';
	import ActivityIcon from '@lucide/svelte/icons/activity';
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import type { JobResource } from '#lib/api/contract.js';
	import { jobsQuery, jobState, running } from '#lib/delivery/jobs.js';
	import { activity as copy, delivery, formatUtc } from '#lib/strings/en.js';
	import * as Popover from '#lib/components/ui/popover/index.js';
	import { buttonVariants } from '#lib/components/ui/button/variants.js';
	import { StateLabel } from '#lib/components/ui/state/index.js';

	/**
	 * The header's Activity indicator: jobs this account may see (imports,
	 * exports, snapshots, predictions), with a count while any runs. Shown only
	 * to accounts that can start such jobs. The stream's job events revalidate
	 * the read; it polls only while something runs.
	 */
	const api = useApi();
	const shell = useShell();
	const info = $derived(shell.session?.kind === 'signedIn' ? shell.session.info : undefined);
	const userId = $derived(info?.account.userId ?? '');
	const relevant = $derived(
		!!info &&
			(info.canCreateDatasets ||
				(shell.catalog ?? []).some((entry) => entry.roles.includes('data_admin')))
	);

	const jobs = createQuery(() => ({
		...jobsQuery(api.jobs, userId),
		enabled: relevant,
		// The one poller: panels read what this keeps current.
		refetchInterval: (query) => (query.state.data?.some(running) ? 3000 : false)
	}));
	const working = $derived((jobs.data ?? []).filter(running));
	const active = $derived(working.length);
	// Everything that runs, then the latest of the rest.
	const list = $derived([
		...working,
		...(jobs.data ?? []).filter((job) => !running(job)).slice(0, 20)
	]);
	let open = $state(false);

	function datasetName(id: string | null | undefined): string {
		return shell.catalog?.find((entry) => entry.datasetId === id)?.name ?? id ?? '';
	}

	function hrefOf(job: JobResource): string | undefined {
		if (job.kind === 'import') return resolve('/imports/[jobId]', { jobId: job.id });
		if (!job.dataset) return undefined;
		const section =
			job.kind === 'export'
				? 'exports'
				: job.kind === 'snapshot'
					? 'snapshots'
					: job.kind === 'prelabel' || job.kind === 'conversion'
						? 'automation'
						: job.kind === 'ingest'
							? 'images'
							: undefined;
		return section
			? resolve('/datasets/[datasetId]/admin/[section=adminSection]', {
					datasetId: job.dataset,
					section
				})
			: undefined;
	}
</script>

{#if relevant}
	<Popover.Root bind:open>
		<Popover.Trigger
			class={buttonVariants({ variant: 'quiet', size: 'icon', class: 'relative' })}
			aria-label={active ? copy.running(active) : copy.idle}
			data-testid="activity-indicator"
		>
			<ActivityIcon class="size-5" strokeWidth={1.75} aria-hidden="true" />
			{#if active}
				<span
					class="absolute top-1 right-1 grid min-w-4 place-items-center rounded-pill bg-lb-signal px-1 text-[0.6875rem] leading-4 font-bold text-lb-signal-ink tabular-nums"
					aria-hidden="true"
				>
					{active}
				</span>
			{/if}
		</Popover.Trigger>
		<Popover.Content class="w-[min(24rem,calc(100vw-2rem))]" aria-label={copy.title}>
			<h2 class="mb-3 text-lg font-bold">{copy.title}</h2>
			{#if jobs.isError && !jobs.data}
				<p class="text-sm text-lb-danger" role="alert">{copy.failed}</p>
			{:else if !list.length}
				<p class="text-sm text-lb-muted">{copy.empty}</p>
			{:else}
				<ul class="flex max-h-[60vh] flex-col overflow-y-auto" aria-label={copy.title}>
					{#each list as job (job.id)}
						{@const state = jobState(job)}
						{@const target = hrefOf(job)}
						{@const name = copy.open(
							copy.kinds[job.kind] ?? job.kind,
							job.kind === 'import' ? job.id : datasetName(job.dataset)
						)}
						<li class="flex flex-col gap-0.5 border-b border-lb-rule py-2 last:border-b-0">
							{#if target}
								<!-- eslint-disable svelte/no-navigation-without-resolve -- hrefOf() resolves it -->
								<a
									href={target}
									class="truncate font-semibold hover:text-lb-signal"
									onclick={() => (open = false)}
								>
									{name}
								</a>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							{:else}
								<span class="truncate font-semibold">{name}</span>
							{/if}
							<span class="flex flex-wrap items-center gap-x-3 text-sm">
								<StateLabel state={state.glyph} label={delivery.jobState[state.key] ?? state.key} />
								{#if job.createdAtMs != null}
									<time datetime={new Date(job.createdAtMs).toISOString()}>
										{formatUtc(new Date(job.createdAtMs).toISOString())}
									</time>
								{/if}
								{#if running(job)}
									<span class="tabular-nums">
										{copy.progress(job.progress.processed, job.progress.total)}
									</span>
								{/if}
							</span>
						</li>
					{/each}
				</ul>
			{/if}
		</Popover.Content>
	</Popover.Root>
{/if}
