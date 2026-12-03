<script lang="ts">
	import { resolve } from '$app/paths';
	import { Bone, Square } from '@lucide/svelte';
	import type { QueueChoices, WorkKind, WorkPass } from '#lib/api/contract.js';
	import type { DatasetSchema, SchemaTask } from '#lib/api/dataset-schema.js';
	import type { RendererPalette } from '#lib/design/palette.js';
	import ClassGlyph from '#lib/components/ui/class-chip/ClassGlyph.svelte';
	import { formatUtc, workspace as copy } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import type { WorkflowSelection } from '#lib/work/coordinator.svelte.js';
	import { workflowQuery } from '#lib/work/route.js';

	/**
	 * The Workflow panel: the dataset's workflows grouped by class, each with
	 * its Objects and Overview passes. A pass is a link to the route that
	 * shows it; `onopen` turns the click into the intent to work there, so
	 * switching keeps the user working without a second press.
	 */
	let {
		schema,
		tasks,
		kind,
		datasetId,
		selection,
		choices,
		focus,
		palette,
		onopen,
		class: className
	}: {
		schema: DatasetSchema;
		tasks: readonly SchemaTask[];
		kind: WorkKind;
		datasetId: string;
		selection: WorkflowSelection | undefined;
		choices: QueueChoices | undefined;
		focus?: { taskId: string; percent: number; end: number };
		palette: RendererPalette;
		onopen: (selection: WorkflowSelection, event: MouseEvent) => void;
		class?: string;
	} = $props();

	const route = $derived(
		kind === 'review' ? '/datasets/[datasetId]/review' : '/datasets/[datasetId]/annotate'
	);

	// One group per class, in the dataset's class order; a workflow sits under its first class.
	const groups = $derived.by(() => {
		const byClass = schema.classes
			.map((entry) => ({
				classId: entry.classId,
				name: entry.name,
				tasks: tasks.filter((task) => task.classIds[0] === entry.classId)
			}))
			.filter((group) => group.tasks.length);
		const placed = new Set(byClass.flatMap((group) => group.tasks.map((task) => task.taskId)));
		const rest = tasks.filter((task) => !placed.has(task.taskId));
		return rest.length ? [...byClass, { classId: '', name: '', tasks: rest }] : byClass;
	});

	const opportunity = (taskId: string) =>
		choices?.workflows.find((entry) => entry.taskId === taskId);

	function href(task: SchemaTask, pass: WorkPass) {
		return `${resolve(route, { datasetId })}${workflowQuery({ taskId: task.taskId, variant: pass })}`;
	}

	const passes: readonly WorkPass[] = ['objects', 'overview'];
	const reviewNext = $derived(
		(choices?.workflows ?? []).filter((entry) => entry.needsReviewNext > 0)
	);
</script>

<nav aria-label={copy.workflowPanel} class={cn('flex flex-col', className)}>
	{#each groups as group (group.classId)}
		{@const entry = palette.byId.get(group.classId)}
		<section class="flex flex-col gap-1 border-b border-lb-rule px-4 py-3">
			{#if group.name}
				<h3 class="flex items-center gap-2 text-base font-semibold text-lb-ink">
					{#if entry}<ClassGlyph shape={entry.glyph} color={entry.color} />{/if}
					{group.name}
				</h3>
			{/if}
			{#each group.tasks as task (task.taskId)}
				{@const counts = opportunity(task.taskId)}
				{@const current = selection?.taskId === task.taskId}
				<div class={cn('flex flex-col gap-2 rounded-control py-1', current && 'bg-lb-raised/60')}>
					<div class="flex items-baseline gap-2 text-sm">
						{#if task.kindId === 'skeleton'}
							<Bone class="size-4 shrink-0 self-center text-lb-muted" aria-hidden="true" />
						{:else}
							<Square class="size-4 shrink-0 self-center text-lb-muted" aria-hidden="true" />
						{/if}
						<span class="min-w-0 flex-1 truncate font-semibold text-lb-ink" id="wf-{task.taskId}">
							{task.name}
						</span>
						{#if counts}
							<span class="shrink-0 text-lb-muted">{copy.images(counts.availableImages)}</span>
						{/if}
					</div>
					{#if kind === 'annotation' && focus?.taskId === task.taskId}
						<p
							id="focus-{task.taskId}"
							class="text-sm font-semibold text-lb-signal"
							title="Applies to labels in every class of this workflow."
						>
							+{focus.percent}% labeling score until
							<time datetime={new Date(focus.end).toISOString()}>
								{formatUtc(new Date(focus.end).toISOString())}
							</time>
						</p>
					{/if}
					<div role="group" aria-labelledby="wf-{task.taskId}" class="grid grid-cols-2 gap-1">
						{#each passes as pass (pass)}
							{@const here = current && selection?.variant === pass}
							<!-- eslint-disable svelte/no-navigation-without-resolve -- href() resolves the route -->
							<a
								href={href(task, pass)}
								aria-current={here ? 'page' : undefined}
								aria-describedby={kind === 'annotation' && focus?.taskId === task.taskId
									? `focus-${task.taskId}`
									: undefined}
								aria-label={`${task.name}, ${copy.title(pass)}`}
								onclick={(event) => {
									if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey)
										return;
									event.preventDefault();
									onopen({ datasetId, taskId: task.taskId, kind, variant: pass }, event);
								}}
								class={cn(
									'grid min-h-11 place-items-center rounded-control border text-sm font-medium transition-colors focus-visible:outline-offset-2',
									here
										? 'border-transparent bg-lb-signal text-lb-signal-ink'
										: 'border-lb-edge text-lb-ink hover:bg-lb-raised'
								)}
							>
								{copy.title(pass)}
							</a>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						{/each}
					</div>
					{#if counts && counts.lastWorkflowImages > 0}
						<p class="text-xs text-lb-muted">{copy.lastWorkflowOn(counts.lastWorkflowImages)}</p>
					{/if}
				</div>
			{/each}
		</section>
	{/each}
	{#if kind === 'annotation' && reviewNext.length}
		<div class="flex flex-col gap-1 px-4 py-3 text-sm text-lb-muted">
			{#each reviewNext as entry (entry.taskId)}
				<p>{copy.needsReviewNext(entry.name, entry.needsReviewNext)}</p>
			{/each}
		</div>
	{/if}
</nav>
