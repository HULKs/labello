<script lang="ts">
	import { useConfiguration } from '#lib/admin/configuration-editor.svelte.js';
	import { ranges } from '#lib/admin/configuration.js';
	import { Checkbox } from '#lib/components/ui/field/index.js';
	import { admin } from '#lib/strings/en.js';
	import NumberField from './NumberField.svelte';
	import QueueDiagnostics from './QueueDiagnostics.svelte';

	const copy = admin.queue;
	const configuration = useConfiguration();
	const config = $derived(configuration().staged);
	const plain = ['preloadQueueSize', 'historyDepth', 'switchDwell'] as const;
</script>

{#if config}
	<div class="grid max-w-[52rem] gap-x-10 gap-y-5 sm:grid-cols-2" data-testid="queue-panel">
		{#each plain as field (field)}
			<NumberField
				label={copy[field]}
				help={copy.help[field]}
				path={field}
				min={ranges[field][0]}
				max={ranges[field][1]}
				bind:value={config[field]}
			/>
		{/each}
		<NumberField
			label={copy.iouThreshold}
			help={copy.iouHelp}
			path="boundingBoxVisibility.iouThreshold"
			min={0}
			max={1}
			step={0.05}
			bind:value={config.boundingBoxVisibility.iouThreshold}
		/>
		<div class="flex flex-col gap-2 sm:col-span-2">
			<Checkbox
				label={copy.limit}
				bind:checked={
					() => (config.maxPendingOverviews ?? null) !== null,
					(on) => (config.maxPendingOverviews = on ? '10' : null)
				}
			/>
			{#if (config.maxPendingOverviews ?? null) !== null}
				<NumberField
					label={copy.maxPendingOverviews}
					help={copy.limitHelp}
					path="maxPendingOverviews"
					min={ranges.maxPendingOverviews[0]}
					max={ranges.maxPendingOverviews[1]}
					bind:value={
						() => config.maxPendingOverviews,
						(next) => (config.maxPendingOverviews = `${next ?? ''}`)
					}
				/>
			{/if}
		</div>
	</div>
	<QueueDiagnostics datasetId={configuration().datasetId} />
{/if}
