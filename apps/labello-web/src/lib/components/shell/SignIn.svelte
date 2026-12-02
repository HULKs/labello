<script lang="ts">
	import { page } from '$app/state';
	import { createMutation, createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { githubSignInHref, type ApiResult } from '#lib/api/client.js';
	import type { SessionInfo } from '#lib/api/contract.js';
	import { useApi, useShell } from '#lib/app-context.js';
	import type { Session } from '#lib/identity/session.js';
	import { safeNext } from '#lib/navigation/next.js';
	import { queryKeys } from '#lib/query.js';
	import { account, signIn } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { StateGlyph } from '#lib/components/ui/state/index.js';
	import BrandMark from './BrandMark.svelte';

	/**
	 * Only the methods the server advertises are shown. Local administrator
	 * sign-in is a loopback development method: the server offers it only
	 * there, and the client never assumes it.
	 */
	const api = useApi();
	const shell = useShell();
	const queryClient = useQueryClient();

	const next = $derived(safeNext(page.url.searchParams.get('next')));
	const notice = $derived(shell.identity.notice);
	const explained = $derived(
		notice?.kind === 'expired'
			? account.expired
			: notice?.kind === 'signedOutElsewhere'
				? account.signedOutElsewhere
				: undefined
	);

	const options = createQuery(() => ({
		queryKey: queryKeys.authOptions,
		queryFn: async () => {
			const result = await api.authOptions();
			if (!result.ok) throw new Error(result.failure.kind);
			return result.value;
		}
	}));

	const localLogin = createMutation(() => ({
		mutationFn: async (): Promise<SessionInfo> => {
			shell.identity.expectChange();
			// A session change in flight holds every reload until it settles.
			const result: ApiResult<SessionInfo> = await shell.barrier.track(api.localAdminLogin());
			if (!result.ok) throw new Error(result.failure.kind);
			return result.value;
		},
		onError: () => shell.identity.cancelExpectedChange(),
		onSuccess: (info) => {
			// The shell sees the session, purges any previous account and follows `next`.
			// No session read started before the sign-in may overwrite it.
			shell.identity.beginLocalChange();
			const session: Session = shell.identity.stamp({ kind: 'signedIn', info });
			queryClient.setQueryData(queryKeys.session, () => session);
			shell.identity.announce();
		}
	}));
</script>

<section
	class="mx-auto flex w-full max-w-[34rem] flex-col gap-8 px-4 pt-[min(14vh,7rem)] pb-12"
	aria-labelledby="sign-in-title"
>
	<div class="flex flex-col gap-5">
		<div class="flex items-center gap-3">
			<BrandMark class="size-12" />
			<span class="text-[2.5rem] leading-none font-extrabold tracking-[-0.03em] text-lb-ink">
				Labello
			</span>
		</div>
		<!-- The touchline, drawn once: completeness is what this product is for. -->
		<div class="sign-in-rail flex h-1 w-full gap-0.5" aria-hidden="true">
			<i class="block h-1 flex-[11] bg-lb-done-0"></i>
			<i class="block h-1 flex-[4] bg-lb-done-1"></i>
			<i class="block h-1 flex-[2] bg-lb-done-2"></i>
			<i class="block h-1 flex-[3] bg-lb-done-3 shadow-[inset_0_0_0_1px_var(--lb-edge)]"></i>
		</div>
	</div>

	<div class="flex flex-col gap-2">
		<h1 id="sign-in-title" class="text-2xl font-bold text-balance">{signIn.title}</h1>
		<p class="text-lb-muted">{next ? signIn.continuesTo : signIn.body}</p>
	</div>

	{#if explained}
		<div class="flex items-start gap-3" role="status">
			<span class="mt-0.5"><StateGlyph state="warning" /></span>
			<div class="flex flex-col gap-1">
				<p class="font-semibold text-lb-ink">{explained.title}</p>
				<p class="text-sm text-lb-muted">{explained.body}</p>
			</div>
		</div>
	{/if}

	{#if options.data}
		<div class="flex flex-col items-stretch gap-3 sm:items-start">
			{#if options.data.githubOauth}
				<Button
					variant="primary"
					href={githubSignInHref(next ?? '/datasets')}
					data-sveltekit-reload
					onclick={() => shell.identity.expectExternalSignIn()}
				>
					{signIn.github}
				</Button>
			{/if}
			{#if options.data.localAdminLogin}
				<Button
					variant={options.data.githubOauth ? 'secondary' : 'primary'}
					aria-describedby="local-admin-hint"
					aria-disabled={localLogin.isPending}
					onclick={() => {
						if (!localLogin.isPending) localLogin.mutate();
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
	{:else if options.isError}
		<div class="flex flex-col items-start gap-3">
			<p role="alert" class="text-lb-danger">{signIn.optionsFailed}</p>
			<Button onclick={() => options.refetch()}>{signIn.retry}</Button>
		</div>
	{/if}
	{#if localLogin.isError}
		<p role="alert" class="text-lb-danger">{signIn.failed}</p>
	{/if}
</section>

<style>
	/* The one orchestrated moment: the rail fills from the left on arrival. */
	@media (prefers-reduced-motion: no-preference) {
		.sign-in-rail {
			transform-origin: left center;
			animation: rail-in 720ms var(--lb-ease, cubic-bezier(0.2, 0, 0, 1)) both;
		}
	}
	@keyframes rail-in {
		from {
			transform: scaleX(0);
		}
		to {
			transform: scaleX(1);
		}
	}
</style>
