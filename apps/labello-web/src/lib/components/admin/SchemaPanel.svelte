<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import { useConfiguration } from '#lib/admin/configuration-editor.svelte.js';
	import { unwrap } from '#lib/api/errors.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import Notice from '#lib/components/data/Notice.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { admin } from '#lib/strings/en.js';
	import ClassList from './ClassList.svelte';
	import WorkflowEditor from './WorkflowEditor.svelte';

	let { datasetId }: { datasetId: string } = $props();
	const copy = admin.schema;
	const api = useApi();
	const dataset = new DatasetView(useShell(), () => datasetId);
	const configuration = useConfiguration();
	const config = $derived(configuration().staged);
	const removed = $derived(configuration().errors.filter((error) => error.path === 'tasks'));

	// The admin area reads it for every section; here it can be asked again.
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
			{#if schema.isError && !schema.data}
				<Notice state="danger" level={3} title={copy.pinsFailed} urgent>
					{#snippet actions()}
						<Button onclick={() => void schema.refetch()}>{admin.retry}</Button>
					{/snippet}
				</Notice>
			{/if}
			{#each removed as error (error.params.taskId)}
				<Notice
					state="warning"
					level={3}
					title={copy.pinnedRemoved(error.params.name ?? '')}
					body={admin.errors(error)}
				>
					{#snippet actions()}
						<Button onclick={() => configuration().restorePoints(error.params.taskId ?? '')}>
							{copy.restoreWorkflow}
						</Button>
					{/snippet}
				</Notice>
			{/each}
			{#if config.tasks.length}
				<ul class="border-t border-lb-rule">
					{#each config.tasks as task, index (task.taskId)}
						<WorkflowEditor {task} {index} />
					{/each}
				</ul>
			{:else}
				<p class="max-w-[60ch] text-lb-muted">{copy.noWorkflows}</p>
			{/if}
		</section>
	</div>
{/if}
