<script lang="ts">
	import { resolve } from '$app/paths';
	import { useShell } from '#lib/app-context.js';
	import { useConfiguration } from '#lib/admin/configuration-editor.svelte.js';
	import { Field, Input } from '#lib/components/ui/field/index.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import type { AdminSection } from '#lib/navigation/access.js';
	import { admin, formatCount } from '#lib/strings/en.js';
	import { errorText } from './errors.js';

	let { datasetId }: { datasetId: string } = $props();
	const copy = admin.overview;
	const configuration = useConfiguration();
	const editor = $derived(configuration());
	const config = $derived(editor.staged);
	const dataset = new DatasetView(useShell(), () => datasetId);

	const images = $derived(dataset.summary?.totalImages ?? 0);
	const people = $derived(Object.values(config?.members ?? {}).filter((r) => r.length).length);
	const workflows = $derived(config?.tasks.filter((task) => task.enabled).length ?? 0);
	/** What the dataset still needs before people can label, in order. */
	const next = $derived.by(() => {
		const steps: { section: AdminSection; label: string }[] = [];
		if (!images) steps.push({ section: 'images', label: copy.addImages });
		if (!workflows) steps.push({ section: 'schema', label: copy.addWorkflows });
		if (people < 2) steps.push({ section: 'people', label: copy.invite });
		return steps;
	});
</script>

{#if config}
	<div class="flex max-w-[44rem] flex-col gap-10">
		<Field label={copy.name} error={errorText(editor, 'name')} class="max-w-[28rem]">
			{#snippet control(attrs)}<Input {...attrs} bind:value={config.name} />{/snippet}
		</Field>
		<dl class="grid grid-cols-3 gap-4 border-t-4 border-lb-ink pt-4">
			{#each [[copy.facts.images, images], [copy.facts.workflows, workflows], [copy.facts.people, people]] as const as [label, count] (label)}
				<div class="flex flex-col-reverse justify-end">
					<dt class="text-sm text-lb-muted">{label}</dt>
					<dd class="text-3xl font-extrabold tabular-nums">{formatCount(count)}</dd>
				</div>
			{/each}
		</dl>
		<section class="flex flex-col gap-2" aria-labelledby="admin-next">
			<h2 id="admin-next" class="text-xl font-bold">{copy.next}</h2>
			{#if next.length}
				<ul class="divide-y divide-lb-rule border-y border-lb-rule">
					{#each next as step (step.section)}
						<li>
							<a
								class="flex min-h-11 items-center font-semibold text-lb-signal underline-offset-4 hover:underline"
								href={resolve('/datasets/[datasetId]/admin/[section=adminSection]', {
									datasetId,
									section: step.section
								})}
							>
								{step.label}
							</a>
						</li>
					{/each}
				</ul>
			{:else}
				<p class="text-lb-muted">{copy.ready}</p>
			{/if}
		</section>
	</div>
{/if}
