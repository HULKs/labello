<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { untrack } from 'svelte';
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import { useApi, useShell } from '#lib/app-context.js';
	import type { ModelOutput } from '#lib/api/administration.js';
	import { useConfiguration } from '#lib/admin/configuration-editor.svelte.js';
	import { mappedClass, type SuggestionModel } from '#lib/admin/configuration.js';
	import { unwrap } from '#lib/api/errors.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { ConfirmDialog } from '#lib/components/ui/dialog/index.js';
	import { Checkbox, Field, Input, Select } from '#lib/components/ui/field/index.js';
	import { StateGlyph } from '#lib/components/ui/state/index.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { admin } from '#lib/strings/en.js';
	import { errorText } from './errors.js';
	import NumberField from './NumberField.svelte';

	/**
	 * One suggestion model. The file is checked as soon as its name is complete;
	 * the output, its size and its classes fill themselves in from the answer.
	 */
	let { model, index, datasetId }: { model: SuggestionModel; index: number; datasetId: string } =
		$props();

	const copy = admin.models;
	const api = useApi();
	const dataset = new DatasetView(useShell(), () => datasetId);
	const configuration = useConfiguration();
	const editor = $derived(configuration());
	const config = $derived(editor.staged!);
	const path = $derived(`prelabelConfigs[${index}]`);
	const problems = $derived(
		editor.errors.filter((error) => error.path.startsWith(`${path}.`)).length
	);
	const saved = $derived(
		editor.baseline?.prelabelConfigs.find((entry) => entry.configId === model.configId)
	);
	const savedFile = $derived(saved?.model.location);
	const savedSpec = $derived(saved?.yolo);
	// svelte-ignore state_referenced_locally
	let open = $state(!saved);
	let removing = $state(false);

	// Wait for a pause in typing before asking the server to read the file.
	const complete = (name: string) => /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.onnx$/.test(name);
	// svelte-ignore state_referenced_locally
	let file = $state(model.model.location);
	$effect(() => {
		const location = model.model.location;
		const timer = setTimeout(() => (file = location), 400);
		return () => clearTimeout(timer);
	});
	const check = createQuery(() => ({
		queryKey: dataset.key('model', file),
		queryFn: async () => unwrap(await api.checkModel(datasetId, file)),
		enabled: open && complete(file) && !!dataset.userId
	}));
	/** The answer is about the file named now, not the one before this edit. */
	const answered = $derived(file === model.model.location);
	const outputs = $derived(
		(!answered || check.data?.problem ? [] : (check.data?.outputs ?? [])).filter(
			(output) => output.profile
		)
	);
	const output = $derived(
		outputs.find((entry) => entry.tensor.name === model.yolo?.outputName) ??
			(outputs.length === 1 ? outputs[0] : undefined)
	);

	function choose(next: ModelOutput) {
		const inspection = check.data;
		if (!inspection?.inputSize || !next.profile) return;
		const before = model.yolo;
		const isThis = (spec: typeof before) =>
			spec?.outputName === next.tensor.name && spec.modelDigest === inspection.modelDigest;
		if (isThis(before)) return;
		// Back to the saved model: its own mapping still fits.
		if (savedSpec && (isThis(savedSpec) || (!savedSpec.modelDigest && file === savedFile))) {
			model.yolo = structuredClone(savedSpec);
			decided();
			return;
		}
		const { classCount, classNames, keypointCount } = next.profile;
		const named = (id: number) =>
			config.labelClasses.find(
				(entry) => entry.name.toLowerCase() === classNames[id]?.toLowerCase()
			)?.classId;
		const layout = config.tasks.find(
			(task) => task.skeleton?.keypoints.length === keypointCount
		)?.skeleton;
		// A position in another file can be another class: only names are suggested.
		const ids = Array.from({ length: classCount }, (_, id) => id);
		model.yolo = {
			inputSize: inspection.inputSize,
			outputName: next.tensor.name,
			modelDigest: inspection.modelDigest,
			classCount,
			classMappings: ids.flatMap((modelClassId) => {
				const classId = named(modelClassId);
				return classId ? [{ modelClassId, classId }] : [];
			}),
			keypoints:
				before?.keypoints?.length === keypointCount
					? before.keypoints
					: Array.from(
							{ length: keypointCount },
							(_, at) => layout?.keypoints[at]?.name ?? `keypoint_${at + 1}`
						)
		};
		decided(before ? ids.filter((id) => !named(id)) : []);
	}
	const undecided = $derived(editor.undecided[model.configId] ?? []);
	function decided(left: readonly number[] = []) {
		editor.undecided = { ...editor.undecided, [model.configId]: left };
	}
	// A saved model keeps its settings until something about it is edited.
	$effect(() => {
		const only = output;
		const fresh =
			!saved || file !== savedFile || model.yolo?.modelDigest !== savedSpec?.modelDigest;
		if (only && fresh && file === model.model.location) untrack(() => choose(only));
	});

	function map(modelClassId: number, classId: string) {
		const digest = check.data?.modelDigest;
		if (!output?.profile || !digest) return;
		// The file behind this name was replaced since it was mapped.
		if (model.yolo?.modelDigest && model.yolo.modelDigest !== digest) choose(output);
		const spec = model.yolo;
		if (!spec) return;
		// Older models map classes by position; the first edit names each one.
		const entries = Array.from({ length: output.profile.classCount }, (_, id) => ({
			modelClassId: id,
			classId: id === modelClassId ? classId : (mappedClass(spec, id) ?? '')
		}));
		spec.classIds = [];
		spec.classCount = output.profile.classCount;
		spec.outputName = output.tensor.name;
		spec.modelDigest = digest;
		spec.classMappings = entries.filter((mapping) => mapping.classId);
		decided(undecided.filter((id) => id !== modelClassId));
	}

	function remove() {
		config.prelabelConfigs = config.prelabelConfigs.filter(
			(entry) => entry.configId !== model.configId
		);
		for (const task of config.tasks)
			task.prelabelConfigIds = task.prelabelConfigIds.filter((id) => id !== model.configId);
	}
</script>

<li class="border-b border-lb-rule">
	<details bind:open data-model={model.configId} class="group">
		<summary
			class="flex min-h-14 cursor-pointer list-none items-center gap-3 py-2 [&::-webkit-details-marker]:hidden"
		>
			<ChevronRightIcon
				class="size-5 shrink-0 text-lb-muted transition-transform duration-(--lb-dur-1) group-open:rotate-90"
				aria-hidden="true"
			/>
			<span class="min-w-0 flex-1">
				<span class="block font-semibold wrap-anywhere">{model.name || copy.fresh}</span>
				<span class="block text-sm wrap-anywhere text-lb-muted">{model.model.location}</span>
			</span>
			{#if problems}
				<StateGlyph state="danger" /><span class="sr-only">{admin.fieldsToFix(problems)}</span>
			{/if}
		</summary>
		<div class="grid gap-x-10 gap-y-5 pt-2 pb-8 pl-8 max-sm:pl-0 lg:grid-cols-2">
			<div class="flex min-w-0 flex-col gap-5">
				<Field label={copy.name} error={errorText(editor, `${path}.name`)}>
					{#snippet control(attrs)}<Input {...attrs} bind:value={model.name} />{/snippet}
				</Field>
				<Field
					label={copy.file}
					help={copy.fileHelp}
					error={errorText(editor, `${path}.model.location`)}
				>
					{#snippet control(attrs)}
						<Input
							{...attrs}
							class="font-mono"
							spellcheck="false"
							autocomplete="off"
							bind:value={model.model.location}
						/>
					{/snippet}
				</Field>
				<Field label={copy.version}>
					{#snippet control(attrs)}
						<Input
							{...attrs}
							bind:value={
								() => model.model.version ?? '',
								(text) => (model.model.version = `${text ?? ''}` || null)
							}
						/>
					{/snippet}
				</Field>
				<Checkbox label={copy.available} bind:checked={model.availableToAnnotators} />
				<NumberField
					label={copy.confidence}
					help={copy.thresholdHelp}
					path="{path}.outputProcessing.confidenceThreshold"
					min={0}
					max={1}
					step="any"
					bind:value={model.outputProcessing.confidenceThreshold}
				/>
				<NumberField
					label={copy.overlap}
					help={copy.thresholdHelp}
					path="{path}.outputProcessing.suppressOverlapsIou"
					min={0}
					max={1}
					step="any"
					bind:value={model.outputProcessing.suppressOverlapsIou}
				/>
			</div>
			<div class="flex min-w-0 flex-col gap-5">
				<div class="text-sm" role="status" data-testid="model-check">
					{#if !complete(model.model.location)}<!-- nothing to check -->{:else if !answered || check.isPending}
						{copy.checking}
					{:else if check.isError}
						<p class="text-lb-danger">{copy.checkFailed}</p>
					{:else if !outputs.length}
						<p class="text-lb-danger">{copy.unsupported}</p>
					{:else if output?.profile}
						{copy.ready(
							output.profile.classCount,
							output.profile.keypointCount,
							check.data?.inputSize ?? 0
						)}
					{/if}
				</div>
				{#if errorText(editor, `${path}.yolo`)}
					<p class="text-sm text-lb-danger">{errorText(editor, `${path}.yolo`)}</p>
				{/if}
				{#if outputs.length > 1}
					<Field label={copy.output}>
						{#snippet control(attrs)}
							<Select
								{...attrs}
								bind:value={
									() => output?.tensor.name ?? '',
									(name) => {
										const next = outputs.find((entry) => entry.tensor.name === name);
										if (next) choose(next);
									}
								}
							>
								<option value="" disabled>{copy.chooseOutput}</option>
								{#each outputs as entry (entry.tensor.name)}
									<option value={entry.tensor.name}>{entry.tensor.name}</option>
								{/each}
							</Select>
						{/snippet}
					</Field>
				{/if}
				{#if output?.profile && model.yolo}
					<fieldset class="flex min-w-0 flex-col gap-2">
						<legend class="mb-2 text-base font-bold">{copy.mapping}</legend>
						<ul class="max-h-96 divide-y divide-lb-rule overflow-y-auto">
							{#each { length: output.profile.classCount }, id (id)}
								{@const label = output.profile.classNames[id] ?? copy.outputClass(id)}
								<li class="flex flex-wrap items-center gap-x-4 py-1">
									<span class="min-w-0 flex-1 basis-28 wrap-anywhere">{label}</span>
									<Select
										class="flex-1 basis-40"
										aria-label={copy.mapTo(label)}
										bind:value={
											() => (undecided.includes(id) ? '?' : (mappedClass(model.yolo!, id) ?? '')),
											(classId) => map(id, classId ?? '')
										}
									>
										{#if undecided.includes(id)}
											<option value="?" disabled>{copy.chooseClass}</option>
										{/if}
										<option value="">{copy.unmapped}</option>
										{#each config.labelClasses as entry (entry.classId)}
											<option value={entry.classId}>{entry.name}</option>
										{/each}
									</Select>
								</li>
							{/each}
						</ul>
						{#if undecided.length}
							<Button size="sm" class="self-start" onclick={() => decided()}>
								{copy.leaveOut(undecided.length)}
							</Button>
						{/if}
					</fieldset>
					{#if output.profile.keypointCount}
						<Field label={copy.points} help={copy.pointsHelp}>
							{#snippet control(attrs)}
								<Input
									{...attrs}
									value={model.yolo!.keypoints?.join(', ')}
									onchange={(event: Event & { currentTarget: HTMLInputElement }) =>
										(model.yolo!.keypoints = event.currentTarget.value
											.split(',')
											.map((name) => name.trim())
											.filter(Boolean))}
								/>
							{/snippet}
						</Field>
					{/if}
				{/if}
			</div>
			<Button variant="danger" class="justify-self-start" onclick={() => (removing = true)}>
				{admin.removeNamed(model.name || copy.fresh)}
			</Button>
		</div>
	</details>
</li>

<ConfirmDialog
	bind:open={removing}
	title={copy.removeTitle(model.name || copy.fresh)}
	description={copy.removeBody}
	confirmLabel={admin.remove}
	onConfirm={remove}
/>
