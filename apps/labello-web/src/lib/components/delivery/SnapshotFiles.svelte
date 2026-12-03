<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import { unwrap } from '#lib/api/errors.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { snapshotFileHref } from '#lib/delivery/links.js';
	import { delivery as copy, formatBytes } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Field, Input } from '#lib/components/ui/field/index.js';

	/** One snapshot's files, each a download, read from its manifest on demand. */
	let { datasetId, snapshotId, when }: { datasetId: string; snapshotId: string; when: string } =
		$props();

	const step = 50;
	const api = useApi();
	const dataset = new DatasetView(useShell(), () => datasetId);
	const manifest = createQuery(() => ({
		queryKey: dataset.key('snapshots', snapshotId, 'files'),
		queryFn: async () => unwrap(await api.snapshots.manifest(datasetId, snapshotId)),
		enabled: !!dataset.userId,
		staleTime: Infinity
	}));
	let find = $state('');
	let limit = $state(step);
	const files = $derived(manifest.data?.files ?? []);
	const matching = $derived(
		files.filter((file) => file.path.toLowerCase().includes(find.trim().toLowerCase()))
	);
</script>

<div class="flex flex-col gap-3" data-testid="snapshot-files">
	{#if manifest.isError}
		<p class="text-sm text-lb-danger" role="alert">{copy.detailsFailed}</p>
		<div><Button size="sm" onclick={() => manifest.refetch()}>{copy.retry}</Button></div>
	{:else if !manifest.data}
		<p class="text-sm text-lb-muted" role="status">{copy.loading}</p>
	{:else}
		{#if files.length > step}
			<Field label={copy.findFile} class="max-w-80">
				{#snippet control(attrs)}<Input {...attrs} type="search" bind:value={find} />{/snippet}
			</Field>
		{/if}
		<ul class="flex flex-col" aria-label={copy.filesFor(when)}>
			{#each matching.slice(0, limit) as file (file.path)}
				<li class="flex items-center justify-between gap-4">
					<!-- eslint-disable svelte/no-navigation-without-resolve -- a server download -->
					<a
						class="flex min-h-11 items-center font-mono break-all underline underline-offset-2 hover:text-lb-signal"
						href={snapshotFileHref(datasetId, snapshotId, file.path)}
						download
					>
						{file.path}
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
					<span class="shrink-0 text-lb-muted tabular-nums">{formatBytes(file.byteSize)}</span>
				</li>
			{:else}
				<li class="text-lb-muted">{copy.noFiles}</li>
			{/each}
		</ul>
		{#if matching.length > limit}
			<div class="flex items-center gap-4">
				<Button size="sm" onclick={() => (limit += step)}>{copy.detailsMore}</Button>
				<span class="text-lb-muted">{copy.fileCount(limit, matching.length)}</span>
			</div>
		{/if}
	{/if}
</div>
