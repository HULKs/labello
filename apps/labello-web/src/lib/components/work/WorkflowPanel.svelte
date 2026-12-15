<script lang="ts">
	import { Tooltip as TooltipPrimitive } from 'bits-ui';
	import { destinationPath } from '#lib/navigation/paths.js';
	import { Bone, Check, Images, LockKeyhole, RefreshCw, Square, Zap } from '@lucide/svelte';
	import type {
		PassAvailability,
		QueueChoices,
		WorkAvailability,
		WorkKind,
		WorkPass
	} from '#lib/api/contract.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Tooltip } from '#lib/components/ui/tooltip/index.js';
	import type { DatasetSchema, SchemaTask } from '#lib/api/dataset-schema.js';
	import type { RendererPalette } from '#lib/design/palette.js';
	import ClassGlyph from '#lib/components/ui/class-chip/ClassGlyph.svelte';
	import { formatCount, workspace as copy } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import type { WorkflowSelection } from '#lib/work/coordinator.svelte.js';
	import { workflowQuery } from '#lib/work/route.js';

	/**
	 * The Workflow panel: the dataset's workflows grouped by class, each with
	 * its Objects and Overview passes. A pass is a link to the route that
	 * shows it; `onopen` turns the click into the intent to work there, so
	 * switching keeps the user working without a second press.
	 *
	 * `availability` is the server's answer for this account: a pass with
	 * nothing to open is disabled unless it is on screen or a review pass
	 * with a visit to go back to. Until the server answers, or
	 * when it fails, every pass stays open; opening still checks on the server.
	 */
	let {
		schema,
		tasks,
		kind,
		datasetId,
		selection,
		choices,
		availability,
		availabilityFailed = false,
		checking = false,
		oncheck,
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
		availability?: WorkAvailability;
		availabilityFailed?: boolean;
		/** A recheck is in flight. */
		checking?: boolean;
		oncheck?: () => void;
		focus?: { taskId: string; percent: number; pass?: WorkPass };
		palette: RendererPalette;
		onopen: (selection: WorkflowSelection, event: MouseEvent) => void;
		class?: string;
	} = $props();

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

	const opportunity = (taskId: string, pass: WorkPass) =>
		choices?.workflows.find((entry) => entry.taskId === taskId && entry.leadingPass === pass);

	function href(task: SchemaTask, pass: WorkPass) {
		const path = destinationPath(datasetId, kind === 'review' ? 'review' : 'annotate');
		return `${path}${workflowQuery({ taskId: task.taskId, variant: pass })}`;
	}

	const passes: readonly WorkPass[] = ['objects', 'overview'];

	function stateOf(taskId: string, pass: WorkPass): PassAvailability | undefined {
		// A failed refresh can retain the previous query data. It is no longer
		// evidence that a pass is closed; acquisition remains authoritative.
		if (availabilityFailed) return undefined;
		return availability?.passes.find((entry) => entry.taskId === taskId && entry.pass === pass);
	}
	/** Nothing to open: not available, nothing to go back to, and not the pass on screen. */
	function closed(taskId: string, pass: WorkPass): PassAvailability | undefined {
		const state = stateOf(taskId, pass);
		const here = selection?.taskId === taskId && selection?.variant === pass;
		return state && !state.available && !state.history && !here ? state : undefined;
	}
	const anyClosed = $derived(
		tasks.some((task) => passes.some((pass) => closed(task.taskId, pass)))
	);
</script>

{#snippet workflows()}
	{#each groups as group (group.classId)}
		{@const entry = palette.byId.get(group.classId)}
		<section class="flex flex-col gap-1 px-2 pt-3 pb-1">
			{#if group.name}
				<h3 class="flex items-center gap-2 px-2 text-sm font-semibold text-lb-muted">
					{#if entry}<ClassGlyph shape={entry.glyph} color={entry.color} />{/if}
					<span class="wrap-anywhere">{group.name}</span>
					<span class="h-px flex-1 bg-lb-rule"></span>
				</h3>
			{/if}
			{#each group.tasks as task (task.taskId)}
				{@const current = selection?.taskId === task.taskId}
				{@const overviewOpen = !!stateOf(task.taskId, 'overview')?.available}
				{@const boost = kind === 'annotation' && focus?.taskId === task.taskId ? focus : undefined}
				{@const objectsClosed = closed(task.taskId, 'objects')}
				<div class="flex flex-col gap-2 rounded-panel p-2" class:boosted={!!boost && !boost.pass}>
					<div class="flex items-center gap-2">
						{#if task.kindId === 'skeleton'}
							<Bone class="size-4 shrink-0 text-lb-muted" aria-hidden="true" />
						{:else}
							<Square class="size-4 shrink-0 text-lb-muted" aria-hidden="true" />
						{/if}
						<span class="min-w-0 font-semibold wrap-anywhere" id="wf-{task.taskId}">
							{task.name}
						</span>
						{#if boost}
							<span
								id="focus-{task.taskId}"
								role="img"
								aria-label={copy.boost(boost.percent, boost.pass)}
								title={copy.boost(boost.percent, boost.pass)}
								class="flex shrink-0 items-center gap-1 text-sm font-medium text-lb-warning"
							>
								<Zap class="size-4 fill-current" aria-hidden="true" />
								{#if boost.pass}{copy.title(boost.pass)}{/if}
							</span>
						{/if}
					</div>
					<div
						role="group"
						aria-labelledby="wf-{task.taskId}"
						class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,6.5rem),1fr))] gap-2 text-sm"
					>
						{#each passes as pass (pass)}
							{@const here = current && selection?.variant === pass}
							{@const shut = closed(task.taskId, pass)}
							{@const history = stateOf(task.taskId, pass)}
							{@const counts =
								history?.available === false ? undefined : opportunity(task.taskId, pass)}
							{@const recommended = pass === 'overview' && overviewOpen && !!objectsClosed}
							{@const reason = shut
								? copy.passClosed[shut.reason ?? 'unavailable']
								: history && !history.available && history.history
									? copy.passHistory(pass)
									: undefined}
							{@const reasonId = `why-${task.taskId}-${pass}`}
							{@const rewarded = boost && (!boost.pass || boost.pass === pass)}
							{@const countId = `count-${task.taskId}-${pass}`}
							{@const described = [
								rewarded && `focus-${task.taskId}`,
								reason && reasonId,
								counts && countId
							]
								.filter(Boolean)
								.join(' ')}
							{#if reason}
								<span hidden id={reasonId}>{reason}</span>
							{/if}
							{#if shut}
								<!-- Closed: focusable so its reason can be read, but it opens nothing. -->
								<Tooltip text={reason ?? copy.passClosed.unavailable} grouped toggleOnClick>
									{#snippet children(props)}
										<a
											{...props}
											role="link"
											tabindex="0"
											aria-disabled="true"
											class:boosted={boost?.pass === pass}
											aria-describedby={described || undefined}
											aria-label={`${task.name}, ${copy.title(pass)}`}
											class="flex min-h-11 cursor-not-allowed items-center justify-center gap-1 rounded-control border border-dashed border-lb-rule font-medium text-lb-muted"
										>
											<LockKeyhole class="size-3.5 shrink-0" aria-hidden="true" />
											{copy.title(pass)}
										</a>
									{/snippet}
								</Tooltip>
							{:else}
								<!-- eslint-disable svelte/no-navigation-without-resolve -- href() resolves the route -->
								<a
									href={href(task, pass)}
									aria-current={here ? 'page' : undefined}
									class:boosted={boost?.pass === pass}
									aria-describedby={described || undefined}
									aria-label={`${task.name}, ${copy.title(pass)}`}
									onclick={(event) => {
										if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey)
											return;
										event.preventDefault();
										onopen({ datasetId, taskId: task.taskId, kind, variant: pass }, event);
									}}
									class={cn(
										'flex min-h-11 flex-col items-center justify-center rounded-control border font-semibold transition-colors',
										here
											? 'border-transparent bg-lb-signal text-lb-signal-ink hover:bg-lb-signal-hover'
											: recommended
												? 'border-lb-signal text-lb-ink hover:bg-lb-raised'
												: 'border-lb-edge text-lb-ink hover:bg-lb-raised'
									)}
								>
									<span class="flex items-center gap-1">
										{#if here}
											<Check class="size-4 shrink-0" strokeWidth={2.5} aria-hidden="true" />
										{/if}
										{copy.title(pass)}
									</span>
									{#if counts}
										<span
											aria-hidden="true"
											class="inline-flex items-center gap-0.5 text-sm font-medium tabular-nums"
										>
											<Images class="size-3.5" />
											{formatCount(counts.availableImages)}
										</span>
										<span hidden id={countId}>{copy.images(counts.availableImages)}</span>
									{/if}
								</a>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							{/if}
						{/each}
					</div>
				</div>
			{/each}
		</section>
	{/each}
	{#if availabilityFailed || anyClosed}
		<div class="flex flex-wrap items-center justify-center gap-2 px-4 py-2 text-sm text-lb-muted">
			{#if availabilityFailed}<p role="note">{copy.availabilityFailed}</p>{/if}
			{#if oncheck}
				<Button
					variant="quiet"
					class="text-sm text-lb-muted"
					aria-busy={checking}
					onclick={oncheck}
				>
					<RefreshCw class="size-4" aria-hidden="true" />
					{copy.checkAvailability}
				</Button>
			{/if}
		</div>
	{/if}
{/snippet}

<nav aria-label={copy.workflowPanel} class={cn('flex flex-col', className)}>
	<TooltipPrimitive.Provider children={workflows} />
</nav>

<style>
	.boosted {
		--gold: var(--lb-state-warning);
		position: relative;
		background-image: linear-gradient(
			110deg,
			color-mix(in srgb, var(--gold) 13%, transparent),
			transparent
		);
	}

	.boosted::before {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: inherit;
		pointer-events: none;
		box-shadow:
			inset 0 0 0 1px var(--gold),
			inset 0 0 18px color-mix(in srgb, var(--gold) 14%, transparent),
			0 0 10px color-mix(in srgb, var(--gold) 32%, transparent);
		opacity: 0.75;
	}

	@media (prefers-reduced-motion: no-preference) {
		.boosted::before {
			animation: glow 3.6s ease-in-out infinite;
		}
	}

	@keyframes glow {
		0%,
		100% {
			opacity: 0.42;
		}
		50% {
			opacity: 1;
		}
	}
</style>
