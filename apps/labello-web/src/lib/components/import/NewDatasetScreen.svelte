<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { useApi, useShell } from '#lib/app-context.js';
	import { rejectedWith } from '#lib/api/errors.js';
	import { rememberFolder, takeRestart } from '#lib/import/chosen.js';
	import { datasetIdProblem, slugify, type Folder } from '#lib/import/folder.js';
	import { importRecord, saveImportRecord } from '#lib/import/record.js';
	import { newDataset as copy } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Field, Input } from '#lib/components/ui/field/index.js';
	import { Segmented } from '#lib/components/ui/segmented/index.js';
	import Notice from '#lib/components/data/Notice.svelte';
	import CopySchemaPanel from './CopySchemaPanel.svelte';
	import FolderPicker from './FolderPicker.svelte';

	/**
	 * New dataset: one choice of where to start, then one panel with one
	 * action (decision U1). Choosing a folder starts the import job and moves
	 * to its panel, where the upload runs while the user fills in the rest.
	 * A name that is taken keeps the folder and asks only for another name.
	 */
	const api = useApi();
	const shell = useShell();
	const info = $derived(shell.session?.kind === 'signedIn' ? shell.session.info : undefined);

	type Source = 'empty' | 'copy' | 'folder';
	let source = $state<Source>('folder');
	let location = $state<'local' | 'server'>('local');
	let starting = $state(false);
	let problem = $state<string | null>(null);

	/** The folder whose name or ID was taken, with what to call it instead. */
	let taken = $state<{ folder: Folder; name: string; datasetId: string; open?: string } | null>(
		null
	);
	const takenId = $derived(taken ? datasetIdProblem(taken.datasetId.trim()) : null);

	async function start(folder: Folder, name?: string, datasetId?: string) {
		if (starting || !info) return;
		const userId = info.account.userId;
		starting = true;
		problem = null;
		const answer = await api.imports.start(
			{ folderName: folder.name, source: { transport: 'browser_folder' }, name, datasetId },
			crypto.randomUUID()
		);
		starting = false;
		const id = datasetId ?? slugify(folder.name);
		if (!answer.ok) {
			if (rejectedWith(answer.failure, 'conflict'))
				taken = { folder, name: name ?? folder.name, datasetId: id };
			else
				problem =
					answer.failure.kind === 'rejected' && answer.failure.status === 403
						? copy.folder.notAllowed
						: copy.folder.startFailed;
			return;
		}
		// The server answers with the import already open for this name, if there is one.
		const job = answer.value;
		const accepted = 'import' in job.payload ? job.payload.import.acceptedFiles : 0;
		if (
			accepted ||
			importRecord(userId, job.id)?.manifest ||
			job.recoverableAction === 'editImport'
		) {
			taken = { folder, name: name ?? folder.name, datasetId: id, open: job.id };
			return;
		}
		saveImportRecord(userId, job.id, { manifest: null, files: [] });
		rememberFolder(userId, job.id, folder);
		await goto(resolve('/imports/[jobId]', { jobId: job.id }), { replace: true });
	}

	onMount(() => {
		const restart = info && takeRestart(info.account.userId);
		if (restart) void start(restart.folder, restart.name, restart.datasetId);
	});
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
							variant={taken ? 'secondary' : 'primary'}
							label={taken ? copy.folder.chooseAgain : copy.folder.choose}
							disabled={starting}
							onfolder={(folder: Folder) => {
								taken = null;
								void start(folder);
							}}
							onempty={() => (problem = copy.folder.empty)}
						/>
					</div>
					{#if taken}
						{@const entry = taken}
						<form
							class="flex max-w-[40rem] flex-col gap-4 border-t border-lb-rule pt-4"
							aria-labelledby="taken-title"
							onsubmit={(event) => {
								event.preventDefault();
								if (!takenId && entry.name.trim())
									void start(entry.folder, entry.name.trim(), entry.datasetId.trim());
							}}
						>
							<p id="taken-title" role="alert">
								{entry.open
									? copy.folder.alreadyOpen(entry.folder.name)
									: copy.folder.taken(entry.folder.name)}
								{#if entry.open}
									<a class="underline" href={resolve('/imports/[jobId]', { jobId: entry.open })}>
										{copy.folder.openImport}
									</a>
								{/if}
							</p>
							<div class="grid gap-4 sm:grid-cols-2">
								<Field
									label={copy.name}
									error={entry.name.trim() ? undefined : copy.problems.nameMissing}
								>
									{#snippet control(attrs)}
										<Input
											{...attrs}
											value={entry.name}
											oninput={(event: Event) => {
												entry.name = (event.currentTarget as HTMLInputElement).value;
												entry.datasetId = slugify(entry.name);
											}}
										/>
									{/snippet}
								</Field>
								<Field
									label={copy.id}
									help={copy.idHelp}
									error={takenId
										? copy.problems[
												{ empty: 'idMissing', unsafe: 'idUnsafe', tooLong: 'idTooLong' }[takenId]
											]
										: undefined}
								>
									{#snippet control(attrs)}
										<Input {...attrs} class="font-mono" bind:value={entry.datasetId} />
									{/snippet}
								</Field>
							</div>
							<div>
								<Button type="submit" variant="primary" disabled={starting}>
									{copy.folder.continue}
								</Button>
							</div>
						</form>
					{/if}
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
