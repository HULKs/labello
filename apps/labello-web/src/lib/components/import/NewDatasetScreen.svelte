<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { unwrap, newOperationId } from '#lib/api/errors.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import { Field, Input, Select } from '#lib/components/ui/field/index.js';
	import { onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { useApi, useShell } from '#lib/app-context.js';
	import { rejectedWith, statusOf } from '#lib/api/errors.js';
	import { ImportSession } from '#lib/import/session.svelte.js';
	import type { Folder } from '#lib/import/folder.js';
	import { newDataset as copy } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Segmented } from '#lib/components/ui/segmented/index.js';
	import Notice from '#lib/components/data/Notice.svelte';
	import CopySchemaPanel from './CopySchemaPanel.svelte';
	import SourceBrowser from './SourceBrowser.svelte';
	import FolderPicker from './FolderPicker.svelte';

	/**
	 * New dataset: one choice of where to start, then one panel with one
	 * action (decision U1). Choosing a folder starts the import job and moves
	 * to its panel, where the upload runs while the user fills in the rest.
	 * A name that is taken is corrected there, on its field.
	 */
	const api = useApi();
	const shell = useShell();
	const info = $derived(shell.session?.kind === 'signedIn' ? shell.session.info : undefined);

	type Source = 'empty' | 'copy' | 'folder';
	let source = $state<Source>('folder');
	let location = $state<'local' | 'server'>('local');
	const caps = createQuery(() => ({
		queryKey: ['import-capabilities', info?.account.userId],
		queryFn: async () => unwrap(await api.imports.capabilities()),
		enabled: !!info?.canCreateDatasets,
		staleTime: 0
	}));
	const roots = $derived(caps.data?.available ? caps.data.serverRoots : []);
	let selectedRoot = $state('');
	const root = $derived(roots.find((r) => r.rootId === selectedRoot) ?? roots[0]);
	const grant = $derived(JSON.stringify([info?.account.userId, root?.rootId]));
	let folderChoice = $state<{ grant: string; path: string } | null>(null);
	const path = $derived(folderChoice?.grant === grant ? folderChoice.path : '');
	function setPath(value: string) {
		folderChoice = { grant, path: value };
	}
	const invalidPath = $derived(
		!!path &&
			(path.includes('\\') ||
				path.split('/').some((part) => !part || part === '.' || part === '..'))
	);
	async function openServerFolder() {
		if (!root || !info || starting || invalidPath) return;
		const owner = info.account.userId;
		starting = true;
		problem = null;
		const folderName = path.split('/').at(-1) || root.rootId;
		const key = newOperationId();
		const body = {
			folderName,
			datasetId: 'upload-' + key,
			source: {
				transport: 'server_directory' as const,
				importRootId: root.rootId,
				relativePath: path
			}
		};
		let result = await api.imports.start(body, key);
		if (
			!result.ok &&
			result.failure.kind === 'unreachable' &&
			!leaving.signal.aborted &&
			owner === info?.account.userId
		)
			result = await api.imports.start(body, key);
		starting = false;
		if (leaving.signal.aborted || owner !== info?.account.userId) return;
		if (result.ok)
			await goto(resolve('/imports/[jobId]', { jobId: result.value.id }), { replace: true });
		else problem = copy.folder.startFailed;
	}
	let starting = $state(false);
	let problem = $state<string | null>(null);

	offerAction('openServerFolder', {
		run: () => void openServerFolder(),
		enabled: () =>
			source === 'folder' && location === 'server' && !!root && !invalidPath && !starting
	});
	let chosen = $state.raw<Folder | null>(null);
	const leaving = new AbortController();
	onDestroy(() => leaving.abort());

	async function start(folder: Folder) {
		if (starting || !info) return;
		chosen = folder;
		starting = true;
		problem = null;
		const started = await ImportSession.start(api, info.account.userId, folder, leaving.signal);
		starting = false;
		if (!started || leaving.signal.aborted) return;
		if ('session' in started) {
			const { jobId } = started.session;
			await goto(resolve('/imports/[jobId]', { jobId }), { replace: true });
			return;
		}
		const { failure } = started;
		problem =
			statusOf(failure) === 403
				? copy.folder.notAllowed
				: rejectedWith(failure, 'conflict')
					? copy.folder.tooMany
					: copy.folder.startFailed;
	}
</script>

<svelte:head><title>{copy.title} · Labello</title></svelte:head>

<section
	class="mx-auto flex w-full max-w-[64rem] flex-col gap-8 px-4 py-10 sm:px-6"
	aria-labelledby="new-dataset-title"
>
	<div class="flex flex-col gap-2">
		<a href={resolve('/datasets')} class="w-fit text-sm text-lb-muted hover:text-lb-signal">
			← {copy.back}
		</a>
		<h1 id="new-dataset-title" class="text-3xl font-extrabold tracking-[-0.02em]">
			{copy.title}
		</h1>
	</div>

	{#if info && !info.canCreateDatasets}
		<Notice state="warning" title={copy.folder.notAllowed} />
	{:else}
		<Segmented
			label={copy.startFrom}
			options={[
				{ value: 'empty', label: copy.sources.empty, disabled: starting },
				{ value: 'copy', label: copy.sources.copy, disabled: starting },
				{ value: 'folder', label: copy.sources.folder, disabled: starting }
			]}
			bind:value={source}
		/>

		{#if source !== 'folder'}
			{#key source}<CopySchemaPanel bind:busy={starting} empty={source === 'empty'} />{/key}
		{:else}
			<div class="flex flex-col gap-6" data-testid="folder-source">
				<div class="flex flex-col gap-2">
					<Segmented
						label={copy.folder.location}
						options={[
							{ value: 'local', label: copy.folder.local, disabled: starting },
							{ value: 'server', label: copy.folder.server, disabled: starting || !roots.length }
						]}
						bind:value={location}
					/>
					{#if !roots.length && !caps.isPending}<p class="text-sm text-lb-muted">
							{caps.isError ? copy.folder.rootsFailed : copy.folder.noRoots}
						</p>{/if}
				</div>
				<div class="flex flex-col gap-2">
					{#if location === 'server'}
						<Field label={copy.folder.root}>
							{#snippet control(attrs)}<Select
									{...attrs}
									value={root?.rootId ?? ''}
									disabled={starting}
									onchange={(event: Event) => {
										selectedRoot = (event.currentTarget as HTMLSelectElement).value;
										folderChoice = null;
									}}
								>
									{#each roots as r (r.rootId)}<option value={r.rootId}>
											{r.displayName}
										</option>{/each}
								</Select>{/snippet}
						</Field>
						<Field
							label={copy.folder.path}
							help={copy.folder.pathHelp}
							error={invalidPath ? copy.folder.pathError : undefined}
						>
							{#snippet control(attrs)}<Input
									{...attrs}
									disabled={starting}
									value={path}
									oninput={(event: Event) =>
										setPath((event.currentTarget as HTMLInputElement).value)}
								/>{/snippet}
						</Field>
						{#if root && info}{#key grant}
								<SourceBrowser
									label={copy.browseFolders}
									rootName={root.displayName}
									folders
									disabled={starting}
									read={(relativePath: string, offset: number, signal: AbortSignal) =>
										api.imports.browseRoot(root.rootId, { relativePath, offset }, signal)}
									onchoose={setPath}
								/>
							{/key}{/if}
						<div>
							<ActionButton
								id="openServerFolder"
								variant="primary"
								busy={starting}
								showShortcut={false}
							/>
						</div>
					{:else}<p class="max-w-[60ch]">{copy.folder.chooseHelp}</p>
						<div>
							<FolderPicker
								variant="primary"
								disabled={starting}
								onfolder={(folder: Folder) => void start(folder)}
								onempty={() => (problem = copy.folder.empty)}
							/>
						</div>
					{/if}{#if starting}
						<p class="text-sm text-lb-muted" role="status">{copy.folder.starting}</p>
					{/if}
					{#if problem}
						<p class="text-sm text-lb-danger" role="alert">{problem}</p>
						{#if chosen && location === 'local'}
							{@const folder = chosen}
							<div>
								<Button onclick={() => void start(folder)}>
									{copy.folder.tryAgain(folder.name)}
								</Button>
							</div>
						{/if}
					{/if}
				</div>
			</div>
		{/if}
	{/if}
</section>
