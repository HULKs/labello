<script lang="ts">
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import { useConfiguration } from '#lib/admin/configuration-editor.svelte.js';
	import { locked, removeWorkflow, suits, type Workflow } from '#lib/admin/configuration.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { ConfirmDialog } from '#lib/components/ui/dialog/index.js';
	import { Checkbox, Field, Input, Select, Textarea } from '#lib/components/ui/field/index.js';
	import { Segmented } from '#lib/components/ui/segmented/index.js';
	import { StateGlyph } from '#lib/components/ui/state/index.js';
	import { admin } from '#lib/strings/en.js';
	import { errorText } from './errors.js';
	import { useShell } from '#lib/app-context.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import TemplateEditor from './TemplateEditor.svelte';
	import PointsEditor from './PointsEditor.svelte';

	let { task, index }: { task: Workflow; index: number } = $props();

	const copy = admin.schema;
	const configuration = useConfiguration();
	const editor = $derived(configuration());
	const dataset = new DatasetView(useShell(), () => editor.datasetId);
	const config = $derived(editor.staged!);
	const path = $derived(`tasks[${index}]`);
	const className = $derived(
		config.labelClasses.find((entry) => entry.classId === task.classIds[0])?.name
	);
	const problems = $derived(
		editor.errors.filter((error) => error.path.startsWith(`${path}.`)).length
	);
	const saved = $derived(editor.baseline?.tasks.find((entry) => entry.taskId === task.taskId));
	const pinned = $derived(locked(saved, editor.pins));
	/** Storage that pins layouts has no layout for a pose workflow added here. */
	const unrecordable = $derived(task.annotationType === 'skeleton' && !!editor.pins && !pinned);
	const models = $derived(config.prelabelConfigs.filter((model) => suits(model, task)));
	// New and broken workflows open by themselves.
	// svelte-ignore state_referenced_locally
	let open = $state(!saved);
	let removing = $state(false);
</script>

<li class="border-b border-lb-rule">
	<details bind:open data-workflow={task.taskId} class="group">
		<summary
			class="flex min-h-14 cursor-pointer list-none items-center gap-3 py-2 [&::-webkit-details-marker]:hidden"
		>
			<ChevronRightIcon
				class="size-5 shrink-0 text-lb-muted transition-transform duration-(--lb-dur-1) group-open:rotate-90"
				aria-hidden="true"
			/>
			<span class="min-w-0 flex-1">
				<span class="block font-semibold wrap-anywhere">{task.name || task.taskId}</span>
				<span class="block text-sm text-lb-muted">
					{[
						copy.kinds[task.annotationType],
						className,
						task.reviewWorkflow === 'approval' && copy.reviews.approval,
						!task.enabled && copy.disabled
					]
						.filter(Boolean)
						.join(' · ')}
				</span>
			</span>
			{#if problems}
				<StateGlyph state="danger" /><span class="sr-only">{admin.fieldsToFix(problems)}</span>
			{/if}
		</summary>
		<div class="grid gap-x-10 gap-y-6 pt-2 pb-8 pl-8 max-sm:pl-0 lg:grid-cols-2">
			<div class="flex min-w-0 flex-col gap-5">
				<Field label={copy.workflowName} error={errorText(editor, `${path}.name`)}>
					{#snippet control(attrs)}<Input {...attrs} bind:value={task.name} />{/snippet}
				</Field>
				<Field
					label={copy.workflowClass}
					error={errorText(editor, `${path}.classIds`) ?? errorText(editor, `${path}.classIds[0]`)}
				>
					{#snippet control(attrs)}
						<Select
							{...attrs}
							bind:value={() => task.classIds[0] ?? '', (id) => (task.classIds = id ? [id] : [])}
						>
							<option value="">{copy.noClass}</option>
							{#each config.labelClasses as entry (entry.classId)}
								<option value={entry.classId}>{entry.name}</option>
							{/each}
						</Select>
					{/snippet}
				</Field>
				<Segmented
					label={copy.review}
					options={(['none', 'approval'] as const).map((value) => ({
						value,
						label: copy.reviews[value]
					}))}
					bind:value={
						() => (task.reviewWorkflow === 'approval' ? 'approval' : 'none'),
						(value) => (task.reviewWorkflow = value)
					}
				/>
				<Field
					label={copy.model}
					help={models.length ? undefined : copy.noSuitableModel}
					error={errorText(editor, `${path}.prelabelConfigIds`) ??
						errorText(editor, `${path}.prelabelConfigIds[0]`)}
				>
					{#snippet control(attrs)}
						<Select
							{...attrs}
							bind:value={
								() => task.prelabelConfigIds[0] ?? '',
								(id) => (task.prelabelConfigIds = id ? [id] : [])
							}
						>
							<option value="">{copy.noModel}</option>
							{#each config.prelabelConfigs.filter((model) => models.includes(model) || task.prelabelConfigIds.includes(model.configId)) as model (model.configId)}
								<option value={model.configId}>{model.name}</option>
							{/each}
						</Select>
					{/snippet}
				</Field>
				<div>
					<Checkbox label={copy.enabled} bind:checked={task.enabled} />
					<p class="text-xs text-lb-muted">{copy.enabledHelp}</p>
				</div>
			</div>
			<fieldset class="flex min-w-0 flex-col gap-5">
				<legend class="mb-4 text-base font-bold">{copy.instructions}</legend>
				<Field
					label={copy.instructionsTitle}
					error={errorText(editor, `${path}.instructions.title`)}
				>
					{#snippet control(attrs)}
						<Input {...attrs} bind:value={task.instructions.title} />
					{/snippet}
				</Field>
				<Field label={copy.instructionsText}>
					{#snippet control(attrs)}
						<Textarea {...attrs} bind:value={task.instructions.exampleText} />
					{/snippet}
				</Field>
				<Field
					label={copy.exampleImages}
					help={copy.exampleImagesHelp}
					error={task.instructions.exampleImages
						.map((_, at) => errorText(editor, `${path}.instructions.exampleImages[${at}]`))
						.find(Boolean)}
				>
					{#snippet control(attrs)}
						<Textarea
							{...attrs}
							class="font-mono"
							spellcheck="false"
							value={task.instructions.exampleImages.join('\n')}
							onchange={(event: Event & { currentTarget: HTMLTextAreaElement }) =>
								(task.instructions.exampleImages = event.currentTarget.value
									.split('\n')
									.map((line) => line.trim())
									.filter(Boolean))}
						/>
					{/snippet}
				</Field>
			</fieldset>
			{#if task.annotationType === 'skeleton' && task.skeleton}
				{#if unrecordable}
					<p class="flex items-start gap-2 text-sm lg:col-span-2">
						<StateGlyph state="warning" class="size-4" />{copy.unrecordable}
					</p>
				{/if}
				{#if errorText(editor, `${path}.skeleton`)}
					<div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm lg:col-span-2">
						<p class="text-lb-danger">{errorText(editor, `${path}.skeleton`)}</p>
						{#if pinned}
							<Button size="sm" onclick={() => editor.restorePoints(task.taskId)}>
								{copy.restorePoints}
							</Button>
						{/if}
					</div>
				{/if}
				{#if open && editor.pins?.includes(task.taskId) && dataset.isAdmin}
					{#key JSON.stringify([dataset.userId, dataset.id, task.taskId])}<TemplateEditor
							datasetId={dataset.id}
							taskId={task.taskId}
							path="{path}.skeleton"
						/>{/key}
				{:else}<PointsEditor layout={task.skeleton} path="{path}.skeleton" {pinned} />{/if}
			{/if}
			<!-- The server keeps every pose workflow whose points are pinned. -->
			{#if !pinned}
				<Button variant="danger" class="justify-self-start" onclick={() => (removing = true)}>
					{admin.removeNamed(task.name || task.taskId)}
				</Button>
			{/if}
		</div>
	</details>
</li>

<ConfirmDialog
	bind:open={removing}
	title={copy.removeWorkflow.title(task.name || task.taskId)}
	description="{copy.removeWorkflow.body} {copy.unsavedOnly}"
	confirmLabel={admin.remove}
	onConfirm={() => removeWorkflow(config, task.taskId)}
/>
