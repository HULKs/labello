<script lang="ts">
	import { page } from '$app/state';
	import AdminSection from '#lib/components/delivery/AdminSection.svelte';
	import ConversionPanel from '#lib/components/conversion/ConversionPanel.svelte';
	import PendingScreen from '#lib/components/screens/PendingScreen.svelte';
	import { isAdminSection } from '#lib/navigation/access.js';
	import { conversion, pending } from '#lib/strings/en.js';

	const section = $derived(page.params.section ?? '');
	const datasetId = $derived(page.params.datasetId ?? '');
	const title = $derived(
		pending.admin(isAdminSection(section) ? pending.adminSections[section] : section)
	);
</script>

{#if section === 'automation'}
	{#key datasetId}
		<AdminSection title={pending.adminSections.automation}>
			<section class="flex flex-col gap-4" aria-labelledby="conversion-title">
				<h2 id="conversion-title" class="text-2xl font-bold">{conversion.title}</h2>
				<ConversionPanel {datasetId} />
			</section>
		</AdminSection>
	{/key}
{:else}
	<PendingScreen {title} />
{/if}
