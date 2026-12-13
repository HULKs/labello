<script lang="ts">
	import { page } from '$app/state';
	import { useShell } from '#lib/app-context.js';
	import { Touchline } from '#lib/components/ui/touchline/index.js';
	import type { CompletionCounts } from '#lib/design/completion.js';
	import { statsHref } from '#lib/navigation/overlays.js';

	let {
		datasetId,
		counts,
		updating
	}: {
		datasetId: string;
		counts: CompletionCounts;
		updating: boolean;
	} = $props();

	const shell = useShell();
</script>

<Touchline
	{counts}
	{updating}
	progressHref={statsHref(page.shallow?.url ?? page.url, datasetId)}
	onprogress={(trigger: HTMLElement | null) =>
		shell.openOverlay({ kind: 'stats', scope: datasetId }, trigger)}
/>
