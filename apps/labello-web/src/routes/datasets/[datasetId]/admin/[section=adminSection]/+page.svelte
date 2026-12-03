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
	import PendingScreen from '#lib/components/screens/PendingScreen.svelte';
	import { isAdminSection } from '#lib/navigation/access.js';
	import { admin, conversion, pending } from '#lib/strings/en.js';

	const section = $derived(page.params.section ?? '');
	const datasetId = $derived(page.params.datasetId ?? '');
	const name = $derived(isAdminSection(section) ? pending.adminSections[section] : section);
	const panels = {
		overview: OverviewPanel,
		people: PeoplePanel,
		schema: SchemaPanel,
		images: ImagesPanel
	};
	const Panel = $derived(panels[section as keyof typeof panels]);
</script>

{#if Panel}
	<AdminSection title={name}><Panel {datasetId} /></AdminSection>
{:else if section === 'automation'}
	<AdminSection title={name}>
		<div class="flex flex-col gap-14">
			<section class="flex flex-col gap-4" aria-labelledby="conversion-title">
				<h2 id="conversion-title" class="text-2xl font-bold">{conversion.title}</h2>
				<ConversionPanel {datasetId} />
			</section>
			<section class="flex flex-col gap-4" aria-labelledby="queue-title">
				<h2 id="queue-title" class="text-2xl font-bold">{admin.queue.title}</h2>
				<QueuePanel />
			</section>
			<section class="flex flex-col gap-4" aria-labelledby="models-title">
				<h2 id="models-title" class="text-2xl font-bold">{admin.models.title}</h2>
				<ModelsPanel {datasetId} />
			</section>
		</div>
	</AdminSection>
{:else}
	<PendingScreen title={pending.admin(name)} />
{/if}
