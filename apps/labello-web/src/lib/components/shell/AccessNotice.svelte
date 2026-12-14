<script lang="ts">
	import { resolve } from '$app/paths';
	import type { Access } from '#lib/navigation/access.js';
	import { access as copy, shell } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import OutcomeNotice from '#lib/components/work/OutcomeNotice.svelte';

	/**
	 * A route the client will not show. It discloses nothing the server did
	 * not: an unknown dataset and one without a role read the same.
	 */
	let { access }: { access: Extract<Access, { kind: 'noDataset' | 'noRole' | 'notCreator' }> } =
		$props();

	const notice = $derived.by(() => {
		switch (access.kind) {
			case 'noDataset':
				return copy.noDataset(access.datasetId);
			case 'notCreator':
				return copy.notCreator;
			case 'noRole':
				return access.dataset.roles.length === 0
					? copy.noRoleAtAll(access.dataset.name)
					: copy.noRole(
							shell.destination[access.destination],
							access.dataset.name,
							copy.roleFor[access.destination]
						);
		}
	});
</script>

<div class="mx-auto w-full max-w-[60ch] px-4 py-12">
	<OutcomeNotice state="warning" title={notice.title} body={notice.body}>
		{#snippet actions()}
			<Button href={resolve('/datasets')}>{copy.toDatasets}</Button>
		{/snippet}
	</OutcomeNotice>
</div>
