<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import { useConfiguration } from '#lib/admin/configuration-editor.svelte.js';
	import { unwrap } from '#lib/api/errors.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { admin } from '#lib/strings/en.js';
	import ClassList from './ClassList.svelte';
	import WorkflowEditor from './WorkflowEditor.svelte';

	let { datasetId }: { datasetId: string } = $props();
	const copy = admin.schema;
	const api = useApi();
	const dataset = new DatasetView(useShell(), () => datasetId);
	const configuration = useConfiguration();
	const config = $derived(configuration().staged);

	// Says which pose layouts the stored poses are pinned to.
	const schema = createQuery(() => ({
		queryKey: dataset.key('schema'),
		queryFn: async () => unwrap(await api.datasetSchema(datasetId)),
		enabled: !!dataset.userId
	}));
</script>

{#if config}
	<div class="flex flex-col gap-12" data-testid="schema-panel">
		<ClassList />
		<section class="flex flex-col gap-4" aria-labelledby="schema-workflows">
			<h2 id="schema-workflows" class="text-2xl font-bold">{copy.workflows}</h2>
			{#if config.tasks.length}
				<ul class="border-t border-lb-rule">
					{#each config.tasks as task, index (task.taskId)}
						<WorkflowEditor {task} {index} schema={schema.data} />
					{/each}
				</ul>
			{:else}
				<p class="max-w-[60ch] text-lb-muted">{copy.noWorkflows}</p>
			{/if}
		</section>
	</div>
{/if}
