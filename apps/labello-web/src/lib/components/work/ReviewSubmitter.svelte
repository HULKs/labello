<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import { queryKeys } from '#lib/query.js';
	import { unwrap } from '#lib/api/errors.js';
	import PresenceAvatar from '../shell/PresenceAvatar.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	let {
		datasetId,
		imageId,
		taskId,
		assignmentId,
		revision
	}: {
		datasetId: string;
		imageId: string;
		taskId: string;
		assignmentId: string;
		revision: string;
	} = $props();
	const api = useApi(),
		shell = useShell();
	const owner = $derived(
		shell.session?.kind === 'signedIn' ? shell.session.info.account.userId : ''
	);
	const query = createQuery(() => ({
		queryKey: [
			...queryKeys.dataset(owner, datasetId),
			'review-submitter',
			imageId,
			taskId,
			assignmentId,
			revision
		],
		enabled: !!owner,
		gcTime: 0,
		retry: false,
		queryFn: async ({ signal }) =>
			unwrap(await api.reviewSubmitters(datasetId, imageId, signal)).find(
				(row) => row.taskId === taskId
			) ?? null
	}));
</script>

{#if owner}
	<div class="flex items-center gap-2 px-4 text-sm" data-testid="review-submitter">
		{#if query.isPending}<span role="status">Loading submitter…</span>
		{:else if query.isError}<span role="status">Submitter unavailable.</span><Button
				variant="quiet"
				onclick={() => query.refetch()}
			>
				Retry
			</Button>
		{:else if query.data}{#key JSON.stringify( [owner, query.data.userId, query.data.githubUserId] )}<PresenceAvatar
					userId={owner}
					id={query.data.githubUserId}
					name={query.data.githubLogin || query.data.userId}
				/>{/key}
			<span>Submitted by {query.data.githubLogin || query.data.userId}</span>
		{:else}<span>No submitter recorded.</span>{/if}
	</div>
{/if}
