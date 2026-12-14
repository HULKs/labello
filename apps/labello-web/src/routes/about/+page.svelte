<script lang="ts">
	import { resolve } from '$app/paths';
	import type { BuildIdentity } from '#lib/api/contract.js';
	import { useFeedback } from '#lib/feedback/feedback.svelte.js';
	import { useShell } from '#lib/app-context.js';
	import { buildsDiffer, clientBuild, isKnownBuild, shortCommit } from '#lib/build/identity.js';
	import { about, update } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { StateGlyph } from '#lib/components/ui/state/index.js';

	/** Before and after sign-in: both builds, the mismatch, and a copyable report (AUTH-30/31). */
	const shell = useShell();
	const feedback = useFeedback();
	const server = $derived(shell.serverBuild);
	const differ = $derived(!!server && buildsDiffer(clientBuild, server));
	let manual = $state(false);

	function describe(build: BuildIdentity | undefined): string {
		if (!build) return `${about.server}: ${about.unavailable}`;
		if (!isKnownBuild(build)) return about.development;
		return `${about.release} ${build.releaseTag ?? about.unknown}, ${about.commit} ${build.sourceCommit ?? about.unknown}`;
	}

	const report = $derived(
		[`${about.web}: ${describe(clientBuild)}`, `${about.server}: ${describe(server)}`].join('\n')
	);

	async function copy() {
		try {
			await navigator.clipboard.writeText(report);
			manual = false;
			feedback.announce(about.copied);
		} catch {
			// Disclose the text instead: the user can still copy it by hand.
			manual = true;
		}
	}
</script>

<svelte:head><title>{about.title}</title></svelte:head>

{#snippet build(
	key: string,
	heading: string,
	identity: BuildIdentity | undefined,
	loading: boolean
)}
	<section class="flex flex-col gap-3" aria-labelledby={`build-${key}`}>
		<h2 id={`build-${key}`} class="text-lg font-semibold">{heading}</h2>
		{#if identity}
			{#if isKnownBuild(identity)}
				<dl class="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-1.5 text-sm">
					<dt class="text-lb-muted">{about.release}</dt>
					<dd class="text-lb-ink">{identity.releaseTag ?? about.unknown}</dd>
					<dt class="text-lb-muted">{about.commit}</dt>
					<dd
						class={['truncate text-lb-ink', identity.sourceCommit && 'font-mono']}
						title={identity.sourceCommit ?? undefined}
					>
						{shortCommit(identity.sourceCommit) ?? about.unknown}
					</dd>
				</dl>
			{:else}
				<p class="text-sm text-lb-ink">{about.development}</p>
			{/if}
		{:else if loading}
			<p class="text-sm text-lb-muted" role="status">{about.loading}</p>
		{:else}
			<div class="flex flex-col items-start gap-2">
				<p class="text-sm text-lb-muted">{about.unavailable}</p>
				<Button size="sm" onclick={() => shell.refreshServerBuild()}>{about.retry}</Button>
			</div>
		{/if}
	</section>
{/snippet}

<section
	class="mx-auto flex w-full max-w-[60ch] flex-col gap-8 px-4 py-12"
	aria-labelledby="about-title"
>
	<div class="flex flex-col gap-2">
		<h1 id="about-title" class="text-2xl font-bold">{about.title}</h1>
		<p class="text-lb-muted">{about.body}</p>
	</div>

	{#if differ}
		<div class="flex items-start gap-3" role="status">
			<span class="mt-0.5"><StateGlyph state="warning" /></span>
			<div class="flex flex-col items-start gap-2">
				<p class="font-semibold">{about.mismatch.title}</p>
				<p class="text-sm text-lb-muted">{about.mismatch.body}</p>
			</div>
		</div>
	{/if}

	<div class="grid gap-8 border-y border-lb-rule py-6 sm:grid-cols-2">
		{@render build('web', about.web, clientBuild, false)}
		{@render build('server', about.server, server, shell.serverBuildState === 'pending')}
	</div>

	<div class="flex flex-wrap gap-3">
		<Button onclick={copy}>{about.copy}</Button>
		{#if differ}
			<Button variant="primary" onclick={() => shell.update.reloadNow()}>{update.reloadNow}</Button>
		{/if}
		<Button variant="quiet" href={resolve('/')}>{about.backToWork}</Button>
	</div>

	{#if manual}
		<div class="flex flex-col gap-2">
			<p class="text-sm text-lb-muted" role="status">{about.copyFailed}</p>
			<label class="flex flex-col gap-1.5">
				<span class="text-sm font-semibold">{about.manualCopy}</span>
				<textarea
					class="min-h-20 rounded-control border border-input bg-lb-sunken p-3 font-mono text-sm"
					readonly
					value={report}></textarea>
			</label>
		</div>
	{/if}
</section>
