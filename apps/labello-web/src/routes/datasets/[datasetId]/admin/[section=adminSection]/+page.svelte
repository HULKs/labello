<script lang="ts">
	import { page } from '$app/state';
	import ImagesPanel from '#lib/components/admin/ImagesPanel.svelte';
	import ModelsPanel from '#lib/components/admin/ModelsPanel.svelte';
	import OverviewPanel from '#lib/components/admin/OverviewPanel.svelte';
	import PeoplePanel from '#lib/components/admin/PeoplePanel.svelte';
	import QueuePanel from '#lib/components/admin/QueuePanel.svelte';
	import SchemaPanel from '#lib/components/admin/SchemaPanel.svelte';
	import ConversionPanel from '#lib/components/conversion/ConversionPanel.svelte';
	import AdminSection from '#lib/components/delivery/AdminSection.svelte';
	import ExportPanel from '#lib/components/delivery/ExportPanel.svelte';
	import SnapshotsPanel from '#lib/components/delivery/SnapshotsPanel.svelte';
	import PredictionsPanel from '#lib/components/predictions/PredictionsPanel.svelte';
	import type { AdminSection as Section } from '#lib/navigation/access.js';
	import { admin, conversion, pending, predictions } from '#lib/strings/en.js';

	// The route's matcher admits only known sections; the admin shell remounts per dataset.
	const section = $derived(page.params.section as Section);
	const datasetId = $derived(page.params.datasetId ?? '');
	const panels = {
		overview: OverviewPanel,
		people: PeoplePanel,
		schema: SchemaPanel,
		images: ImagesPanel,
		snapshots: SnapshotsPanel,
		exports: ExportPanel
	};
	const automation = [
		{ id: 'conversion-title', title: conversion.title, Panel: ConversionPanel },
		{ id: 'predictions-title', title: predictions.title, Panel: PredictionsPanel },
		{ id: 'models-title', title: admin.models.title, Panel: ModelsPanel }
	];
</script>

<AdminSection title={pending.adminSections[section]}>
	{#if section === 'automation'}
		<div class="flex flex-col gap-14">
			{#each automation as { id, title, Panel } (id)}
				<section class="flex flex-col gap-4" aria-labelledby={id}>
					<h2 {id} class="text-2xl font-bold">{title}</h2>
					<Panel {datasetId} />
				</section>
			{/each}
			<section class="flex flex-col gap-4" aria-labelledby="queue-title">
				<h2 id="queue-title" class="text-2xl font-bold">{admin.queue.title}</h2>
				<QueuePanel />
			</section>
		</div>
	{:else}
		{@const Panel = panels[section]}
		<Panel {datasetId} />
	{/if}
</AdminSection>
