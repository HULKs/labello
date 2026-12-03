<script lang="ts">
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import XIcon from '@lucide/svelte/icons/x';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import { useConfiguration } from '#lib/admin/configuration-editor.svelte.js';
	import { same } from '#lib/admin/configuration.js';
	import { useImageUpload } from '#lib/admin/image-upload.svelte.js';
	import { useApi, useShell } from '#lib/app-context.js';
	import { unwrap } from '#lib/api/errors.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Field, Input } from '#lib/components/ui/field/index.js';
	import { StateLabel } from '#lib/components/ui/state/index.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { datasetJobs, jobState, running } from '#lib/delivery/jobs.js';
	import { destinationPath } from '#lib/navigation/paths.js';
	import { queryKeys } from '#lib/query.js';
	import { admin } from '#lib/strings/en.js';
	import { errorText } from './errors.js';

	let { datasetId }: { datasetId: string } = $props();
	const copy = admin.images;
	const api = useApi();
	const queries = useQueryClient();
	const dataset = new DatasetView(useShell(), () => datasetId);
	const configuration = useConfiguration();
	const editor = $derived(configuration());
	const config = $derived(editor.staged);

	const jobsKey = $derived([...queryKeys.jobs(dataset.userId), 'list', 'ingest']);
	const jobs = createQuery(() => ({
		queryKey: jobsKey,
		queryFn: async () => unwrap(await api.images.scans()),
		enabled: !!dataset.userId,
		refetchInterval: (query) =>
			datasetJobs(query.state.data, datasetId, 'ingest').some(running) ? 2000 : false
	}));
	const scans = $derived(datasetJobs(jobs.data, datasetId, 'ingest').slice(0, 5));
	const scanning = $derived(scans.some(running));

	const upload = useImageUpload();
	let picker = $state<HTMLInputElement | null>(null);
	const failure = $derived.by(() => {
		const problem = upload.problem;
		if (!problem) return undefined;
		if (problem === 'empty') return copy.noImages;
		return problem === 'scan' ? copy.scanFailed : copy.uploadFailed(problem.done, problem.total);
	});

	// An upload adds its folder to the saved configuration, so staged changes come first.
	const lock = $derived.by(() => {
		if (upload.busy) return copy.lock.busy;
		if (scanning) return copy.lock.scanning;
		if (!editor.dirty || !editor.baseline) return undefined;
		return same(editor.baseline.members, config?.members)
			? copy.lock.configuration
			: copy.lock.members;
	});
	const offered = { enabled: () => !lock, disabledReason: () => lock };
	offerAction('uploadImages', { run: () => picker?.click(), ...offered });
	offerAction('scanImages', { run: () => void upload.scan(), ...offered });

	// A finished scan changes the image count everywhere.
	let settled = '';
	$effect(() => {
		const key = scans.map((job) => `${job.id}:${job.outcome ?? ''}`).join('|');
		if (settled && settled !== key) void queries.invalidateQueries({ queryKey: dataset.key() });
		settled = key;
	});
</script>

<div class="flex max-w-[52rem] flex-col gap-12" data-testid="images-panel">
	<section class="flex flex-col gap-4" aria-labelledby="images-add">
		<h2 id="images-add" class="text-2xl font-bold">{copy.upload}</h2>
		<p class="max-w-[60ch] text-lb-muted">{copy.uploadHelp}</p>
		<div class="flex flex-wrap items-center gap-3">
			<ActionButton id="uploadImages" variant="primary" busy={!!upload.sent} showShortcut={false} />
			<ActionButton id="scanImages" showShortcut={false} />
			<!-- eslint-disable svelte/no-navigation-without-resolve -- destinationPath() resolves these routes -->
			<a
				class="inline-flex min-h-11 items-center px-2 font-semibold text-lb-signal underline underline-offset-4"
				href={destinationPath(datasetId, 'inspect')}
			>
				{copy.explore}
			</a>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		</div>
		<input
			bind:this={picker}
			type="file"
			class="sr-only"
			tabindex="-1"
			aria-hidden="true"
			multiple
			webkitdirectory
			data-testid="folder-input"
			onchange={(event) => {
				const input = event.currentTarget;
				void upload.upload([...(input.files ?? [])]);
				input.value = '';
			}}
		/>
		<p class="text-sm text-lb-muted" role="status" data-testid="upload-state">
			{upload.sent ? copy.uploading(upload.sent.done, upload.sent.total) : (lock ?? '')}
		</p>
		{#if failure}<p class="text-sm text-lb-danger" role="alert">{failure}</p>{/if}
	</section>

	<section class="flex flex-col gap-3" aria-labelledby="images-scans">
		<h2 id="images-scans" class="text-2xl font-bold">{copy.scans}</h2>
		{#if jobs.data && !scans.length}<p class="text-lb-muted">{copy.noScans}</p>{/if}
		<ul class="border-t border-lb-rule empty:hidden" aria-label={copy.scans}>
			{#each scans as job (job.id)}
				{@const view = jobState(job)}
				<li
					class="flex min-h-12 flex-wrap items-center gap-x-6 border-b border-lb-rule py-2 text-sm"
				>
					<StateLabel state={view.glyph} label={copy.states[view.key] ?? view.key} />
					{#if 'ingest' in job.payload}
						<span class="text-lb-muted tabular-nums">{copy.counts(job.payload.ingest)}</span>
					{/if}
				</li>
			{/each}
		</ul>
	</section>

	{#if config}
		<section class="flex flex-col gap-3" aria-labelledby="images-folders">
			<h2 id="images-folders" class="text-2xl font-bold">{copy.folders}</h2>
			<p class="text-lb-muted">{copy.foldersHelp}</p>
			{#if errorText(editor, 'imageRoots')}
				<p class="text-sm text-lb-danger">{errorText(editor, 'imageRoots')}</p>
			{/if}
			<ul class="flex flex-col gap-2 empty:hidden" aria-label={copy.folders}>
				{#each config.imageRoots as root, index (index)}
					<li class="flex items-start gap-2">
						<Field
							label={copy.folder(index)}
							error={errorText(editor, `imageRoots[${index}]`)}
							class="flex-1 [&>label]:sr-only"
						>
							{#snippet control(attrs)}
								<Input
									{...attrs}
									class="font-mono"
									spellcheck="false"
									autocomplete="off"
									bind:value={config.imageRoots[index]}
								/>
							{/snippet}
						</Field>
						<Button
							variant="quiet"
							size="icon"
							aria-label={admin.removeNamed(root || copy.folder(index))}
							onclick={() => config.imageRoots.splice(index, 1)}
						>
							<XIcon aria-hidden="true" />
						</Button>
					</li>
				{/each}
			</ul>
			<Button class="self-start" onclick={() => config.imageRoots.push('')}>
				{copy.addFolder}
			</Button>
		</section>
	{/if}
</div>
