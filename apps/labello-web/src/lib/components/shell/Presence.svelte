<script lang="ts">
	import Users from '@lucide/svelte/icons/users';
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import { unwrap } from '#lib/api/errors.js';
	import { queryKeys } from '#lib/query.js';
	import * as Popover from '#lib/components/ui/popover/index.js';
	import { buttonVariants } from '#lib/components/ui/button/variants.js';
	import PresenceAvatar from './PresenceAvatar.svelte';
	let { userId, datasetId }: { userId: string; datasetId?: string } = $props();
	const api = useApi(),
		shell = useShell();
	const query = createQuery(() => ({
		queryKey: [...queryKeys.presence(userId), datasetId ?? null],
		queryFn: async ({ signal }) => unwrap(await api.presence(signal)),
		gcTime: 0
	}));
	const unavailable = $derived(query.isError || shell.catalogState === 'error');
	const checking = $derived(query.isPending || shell.catalogState === 'pending' || !shell.catalog);
	const users = $derived(
		(unavailable || checking ? [] : (query.data?.users ?? [])).flatMap((user) => {
			const datasets = user.datasets.filter(
				(d) =>
					(!datasetId || d.datasetId === datasetId) &&
					shell.catalog?.some((s) => s.datasetId === d.datasetId)
			);
			return datasets.length ? [{ ...user, datasets }] : [];
		})
	);
	const label = $derived(
		unavailable
			? 'Presence unavailable'
			: checking
				? 'Checking presence…'
				: users.length
					? users.length + ' active ' + (users.length === 1 ? 'labeler' : 'labelers')
					: 'No active labelers'
	);
	const detail = $derived(
		users
			.map(
				(user) =>
					(user.githubLogin ?? user.userId) + ' · ' + user.datasets.map((d) => d.name).join(', ')
			)
			.join('\n')
	);
</script>

<Popover.Root>
	<Popover.Trigger
		class={buttonVariants({ variant: 'quiet', size: 'sm', class: 'h-11 min-w-11 gap-0.5 px-1' })}
		aria-label={'Presence: ' + label}
		title={detail || label}
	>
		{#if users.length}
			<Users class="size-4 lg:hidden" aria-hidden="true" />
			<span class="lg:hidden">{users.length}</span>
			<span class="hidden items-center gap-0.5 lg:flex">
				{#each users.slice(0, 2) as user (user.userId)}
					<PresenceAvatar {userId} id={user.githubUserId} name={user.githubLogin ?? user.userId} />
				{/each}
				{#if users.length > 2}+{users.length - 2}{/if}
			</span>
		{:else}
			<Users class="size-5" strokeWidth={1.75} aria-hidden="true" />
		{/if}
	</Popover.Trigger>
	<Popover.Content aria-label="Presence">
		<h2 class="mb-2 text-lg font-bold">{label}</h2>
		<ul class="max-h-64 overflow-auto">
			{#each users as user (user.userId)}<li class="flex items-center gap-2 py-1">
					<PresenceAvatar {userId} id={user.githubUserId} name={user.githubLogin ?? user.userId} />
					<div class="min-w-0 break-words">
						<span>{user.githubLogin ?? user.userId}{user.userId === userId ? ' (you)' : ''}</span>
						<p class="text-sm text-lb-muted">{user.datasets.map((d) => d.name).join(', ')}</p>
					</div>
				</li>{/each}
		</ul>
	</Popover.Content>
</Popover.Root>
