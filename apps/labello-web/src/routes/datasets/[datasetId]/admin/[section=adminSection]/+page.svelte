<script lang="ts">
	import { page } from '$app/state';
	import PendingScreen from '#lib/components/screens/PendingScreen.svelte';
	import AdminSection from '#lib/components/delivery/AdminSection.svelte';
	import ExportPanel from '#lib/components/delivery/ExportPanel.svelte';
	import SnapshotsPanel from '#lib/components/delivery/SnapshotsPanel.svelte';
	import { isAdminSection } from '#lib/navigation/access.js';
	import { delivery, pending } from '#lib/strings/en.js';

	const section = $derived(page.params.section ?? '');
	const datasetId = $derived(page.params.datasetId ?? '');
	const title = $derived(
		pending.admin(isAdminSection(section) ? pending.adminSections[section] : section)
	);
</script>

{#if section === 'exports'}
	{#key datasetId}
		<AdminSection title={delivery.exportTitle}><ExportPanel {datasetId} /></AdminSection>
	{/key}
{:else if section === 'snapshots'}
	{#key datasetId}
		<AdminSection title={delivery.snapshotTitle}><SnapshotsPanel {datasetId} /></AdminSection>
	{/key}
{:else}
	<PendingScreen {title} />
{/if}
