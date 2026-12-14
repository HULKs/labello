<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { queryKeys } from '#lib/query.js';
	import { avatar, validAvatarId } from './avatar.js';
	import Initials from './Initials.svelte';
	let { userId, id, name }: { userId: string; id?: string | null; name: string } = $props();
	const query = createQuery(() => ({
		queryKey: [...queryKeys.account(userId), 'avatar', id],
		enabled: validAvatarId(id),
		queryFn: ({ signal }) => avatar(id!, signal),
		staleTime: Infinity
	}));
	let src = $state('');
	$effect(() => {
		const url = query.data ? URL.createObjectURL(query.data) : '';
		src = url;
		return () => {
			if (url) URL.revokeObjectURL(url);
		};
	});
</script>

{#if src}<img
		{src}
		alt=""
		width="28"
		height="28"
		class="size-7 shrink-0 rounded-full object-cover"
		onerror={() => (src = '')}
	/>{:else}<Initials {name} />{/if}
