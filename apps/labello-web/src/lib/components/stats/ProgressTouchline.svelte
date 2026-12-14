<script lang="ts">
	import { page } from '$app/state';
	import { useShell } from '#lib/app-context.js';
	import { Touchline } from '#lib/components/ui/touchline/index.js';
	import type { DatasetProgress } from '#lib/api/contract.js';
	import { completionCounts, progressView } from '#lib/stats/progress.js';
	import { statsHref } from '#lib/navigation/overlays.js';

	let {
		datasetId,
		progress
	}: {
		datasetId: string;
		progress: DatasetProgress | null | undefined;
	} = $props();

	const view = $derived(progressView(progress ?? undefined));
	const shell = useShell();
</script>

{#if view.sample}
	<Touchline
		counts={completionCounts(view.sample)}
		updating={view.updating}
		unavailable={view.unavailable}
		progressHref={statsHref(page.shallow?.url ?? page.url, datasetId)}
		onprogress={(trigger: HTMLElement | null) =>
			shell.openOverlay({ kind: 'stats', scope: datasetId }, trigger)}
	/>
{/if}
