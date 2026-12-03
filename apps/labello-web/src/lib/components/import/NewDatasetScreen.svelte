<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { useApi, useShell } from '#lib/app-context.js';
	import { rememberFolder } from '#lib/import/chosen.js';
	import type { Folder } from '#lib/import/folder.js';
	import { newDataset as copy } from '#lib/strings/en.js';
	import { Segmented } from '#lib/components/ui/segmented/index.js';
	import Notice from '#lib/components/data/Notice.svelte';
	import CopySchemaPanel from './CopySchemaPanel.svelte';
	import FolderPicker from './FolderPicker.svelte';

	/**
	 * New dataset: one choice of where to start, then one panel with one
	 * action (decision U1). Choosing a folder starts the import job and moves
	 * to its panel, where the upload runs while the user fills in the rest.
	 */
	const api = useApi();
	const shell = useShell();
	const info = $derived(shell.session?.kind === 'signedIn' ? shell.session.info : undefined);

	type Source = 'empty' | 'copy' | 'folder';
	let source = $state<Source>('folder');
	let location = $state<'local' | 'server'>('local');
	let starting = $state(false);
	let problem = $state<string | null>(null);

	async function start(folder: Folder) {
		starting = true;
		problem = null;
		const answer = await api.imports.start(
			{ folderName: folder.name, source: { transport: 'browser_folder' } },
			crypto.randomUUID()
		);
		if (!answer.ok) {
			starting = false;
			problem =
				answer.failure.kind === 'rejected' && answer.failure.status === 403
					? copy.folder.notAllowed
					: copy.folder.startFailed;
			return;
		}
		rememberFolder(answer.value.id, folder);
		await goto(resolve('/imports/[jobId]', { jobId: answer.value.id }), { replace: true });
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
				{ value: 'empty', label: copy.sources.empty, disabled: true },
				{ value: 'copy', label: copy.sources.copy },
				{ value: 'folder', label: copy.sources.folder }
			]}
			bind:value={source}
		/>
		<p class="-mt-5 max-w-[60ch] text-sm text-lb-muted">{copy.emptyUnavailable}</p>

		{#if source === 'copy'}
			<CopySchemaPanel />
		{:else if source === 'folder'}
			<div class="flex flex-col gap-6" data-testid="folder-source">
				<div class="flex flex-col gap-2">
					<Segmented
						label={copy.folder.location}
						options={[
							{ value: 'local', label: copy.folder.local },
							{ value: 'server', label: copy.folder.server, disabled: true }
						]}
						bind:value={location}
					/>
					<p class="max-w-[60ch] text-sm text-lb-muted">{copy.folder.serverUnavailable}</p>
				</div>
				<div class="flex flex-col gap-2">
					<p class="max-w-[60ch]">{copy.folder.chooseHelp}</p>
					<div>
						<FolderPicker
							variant="primary"
							disabled={starting}
							onfolder={(folder: Folder) => void start(folder)}
							onempty={() => (problem = copy.folder.empty)}
						/>
					</div>
					{#if starting}
						<p class="text-sm text-lb-muted" role="status">{copy.folder.starting}</p>
					{/if}
					{#if problem}
						<p class="text-sm text-lb-danger" role="alert">{problem}</p>
					{/if}
				</div>
			</div>
		{/if}
	{/if}
</section>
