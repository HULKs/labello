<script lang="ts">
	import { page } from '$app/state';
	import PendingScreen from '#lib/components/screens/PendingScreen.svelte';
	import { isAdminSection } from '#lib/navigation/access.js';
	import { pending } from '#lib/strings/en.js';

	const section = $derived(page.params.section ?? '');
	const title = $derived(
		pending.admin(isAdminSection(section) ? pending.adminSections[section] : section)
	);
</script>

<PendingScreen {title} />
