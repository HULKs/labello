<script lang="ts">
	import { useConfiguration } from '#lib/admin/configuration-editor.svelte.js';
	import { newId } from '#lib/admin/configuration.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { admin } from '#lib/strings/en.js';
	import ModelEditor from './ModelEditor.svelte';

	let { datasetId }: { datasetId: string } = $props();
	const copy = admin.models;
	const configuration = useConfiguration();
	const config = $derived(configuration().staged);

	function add() {
		if (!config) return;
		const configId = newId(
			'model',
			config.prelabelConfigs.map((model) => model.configId)
		);
		config.prelabelConfigs.push({
			configId,
			name: '',
			model: { modelId: configId, displayName: configId, location: '', version: null },
			execution: { mode: 'server_side', command: [] },
			outputProcessing: { confidenceThreshold: 0.25, suppressOverlapsIou: 0.7 },
			availableToAnnotators: true,
			yolo: null
		});
	}
</script>

{#if config}
	<div class="flex flex-col gap-4" data-testid="models-panel">
		{#if config.prelabelConfigs.length}
			<ul class="border-t border-lb-rule">
				{#each config.prelabelConfigs as model, index (model.configId)}
					<ModelEditor {model} {index} {datasetId} />
				{/each}
			</ul>
		{:else}
			<p class="max-w-[60ch] text-lb-muted">{copy.none}</p>
		{/if}
		<Button class="self-start" onclick={add}>{copy.add}</Button>
	</div>
{/if}
