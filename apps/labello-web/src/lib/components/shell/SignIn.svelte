<script lang="ts">
	import { createMutation, createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { signInAsLocalAdministrator } from '#lib/api/session.js';
	import { useApi } from '#lib/app-context.js';
	import { queryKeys } from '#lib/query.js';
	import { signIn } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';

	const api = useApi();
	const queryClient = useQueryClient();

	const options = createQuery(() => ({
		queryKey: queryKeys.authOptions,
		queryFn: async () => {
			const result = await api.authOptions();
			if (!result.ok) throw new Error(result.failure.kind);
			return result.value;
		}
	}));

	const localLogin = createMutation(() => ({
		mutationFn: signInAsLocalAdministrator,
		onSuccess: (session) => queryClient.setQueryData(queryKeys.session, session)
	}));
</script>

<section
	class="mx-auto flex w-full max-w-[60ch] flex-col gap-6 px-4 py-12"
	aria-labelledby="sign-in-title"
>
	<div class="flex flex-col gap-2">
		<h1 id="sign-in-title" class="text-2xl font-bold">{signIn.title}</h1>
		<p class="text-lb-muted">{signIn.body}</p>
	</div>
	{#if options.data}
		<div class="flex flex-col items-start gap-3">
			{#if options.data.githubOauth}
				<Button variant="primary" href="/api/auth/github/login" data-sveltekit-reload>
					{signIn.github}
				</Button>
			{/if}
			{#if options.data.localAdminLogin}
				<Button
					variant={options.data.githubOauth ? 'secondary' : 'primary'}
					aria-describedby="local-admin-hint"
					aria-disabled={localLogin.isPending}
					onclick={() => {
						if (!localLogin.isPending) localLogin.mutate(undefined);
					}}
				>
					{signIn.localAdmin}
				</Button>
				<p id="local-admin-hint" class="text-sm text-lb-muted">{signIn.localAdminHint}</p>
			{/if}
			{#if !options.data.githubOauth && !options.data.localAdminLogin}
				<p class="text-lb-muted">{signIn.noMethod}</p>
			{/if}
		</div>
	{/if}
	{#if localLogin.isError || options.isError || localLogin.data?.kind === 'signedOut'}
		<p role="alert" class="text-lb-danger">{signIn.failed}</p>
	{/if}
</section>
