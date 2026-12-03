<script lang="ts">
	import ArrowDownIcon from '@lucide/svelte/icons/arrow-down';
	import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
	import XIcon from '@lucide/svelte/icons/x';
	import { tick } from 'svelte';
	import { useConfiguration } from '#lib/admin/configuration-editor.svelte.js';
	import {
		pointEnds,
		removePoint,
		renamePoint,
		type PoseLayout
	} from '#lib/admin/configuration.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox, Field, Input, Select } from '#lib/components/ui/field/index.js';
	import { admin } from '#lib/strings/en.js';
	import { errorText } from './errors.js';

	/** A pose workflow's points in the order people place them, and how they connect. */
	let { layout, path, pinned }: { layout: PoseLayout; path: string; pinned: boolean } = $props();

	const copy = admin.schema;
	const configuration = useConfiguration();
	const editor = $derived(configuration());
	let list = $state<HTMLElement | null>(null);

	async function move(index: number, by: -1 | 1) {
		const [point] = layout.keypoints.splice(index, 1);
		layout.keypoints.splice(index + by, 0, point!);
		// Focus follows the point, so it can be moved again.
		await tick();
		const row = list?.children[index + by];
		const button = row?.querySelector<HTMLButtonElement>(`[data-move="${by}"]`);
		(button?.getAttribute('aria-disabled') === 'true'
			? row?.querySelector<HTMLButtonElement>(`[data-move="${-by}"]`)
			: button
		)?.focus();
	}

	/** The connections of the point being renamed, taken when its edit begins. */
	let ends: ReturnType<typeof pointEnds> = [];

	let from = $state('');
	let to = $state('');
	const connected = (a: string, b: string) =>
		layout.edges.some(
			(edge) => (edge.from === a && edge.to === b) || (edge.from === b && edge.to === a)
		);
	const free = $derived(!!from && !!to && from !== to && !connected(from, to));
	function connect() {
		if (!free) return;
		layout.edges.push({ from, to });
		from = to;
		to = '';
	}
</script>

<fieldset class="flex min-w-0 flex-col gap-3" disabled={pinned}>
	<legend class="mb-2 text-base font-bold">{copy.points}</legend>
	{#if pinned}
		<p class="text-sm text-lb-muted">{editor.pins ? copy.pinned : copy.pinUnknown}</p>
	{/if}
	{#if errorText(editor, `${path}.keypoints`)}
		<p class="text-sm text-lb-danger">{errorText(editor, `${path}.keypoints`)}</p>
	{/if}
	<ol bind:this={list} class="flex flex-col gap-2 empty:hidden" aria-label={copy.points}>
		{#each layout.keypoints as point, index (index)}
			<li class="flex flex-wrap items-center gap-x-2 gap-y-1">
				<Field
					label={copy.pointName(index)}
					error={errorText(editor, `${path}.keypoints[${index}].name`)}
					class="min-w-0 flex-1 basis-40 [&>label]:sr-only"
				>
					{#snippet control(attrs)}
						<Input
							{...attrs}
							onfocus={() => (ends = pointEnds(layout, index))}
							bind:value={
								() => point.name, (name) => renamePoint(layout, index, String(name ?? ''), ends)
							}
						/>
					{/snippet}
				</Field>
				<Checkbox label={copy.requiredPoint} bind:checked={point.required} />
				{#if !pinned}
					<span class="flex">
						{#each [[-1, copy.moveUp], [1, copy.moveDown]] as const as [by, label] (by)}
							{@const end = !layout.keypoints[index + by]}
							<Button
								variant="quiet"
								size="icon"
								data-move={by}
								aria-label={label(point.name)}
								aria-disabled={end}
								onclick={() => !end && void move(index, by)}
							>
								{#if by < 0}<ArrowUpIcon aria-hidden="true" />{:else}<ArrowDownIcon
										aria-hidden="true"
									/>{/if}
							</Button>
						{/each}
						<Button
							variant="quiet"
							size="icon"
							aria-label={admin.removeNamed(point.name || copy.pointName(index))}
							onclick={() => removePoint(layout, index)}
						>
							<XIcon aria-hidden="true" />
						</Button>
					</span>
				{/if}
			</li>
		{/each}
	</ol>
	{#if !pinned}
		<Button class="self-start" onclick={() => layout.keypoints.push({ name: '', required: false })}>
			{copy.addPoint}
		</Button>
	{/if}
	<div class="flex flex-col">
		<Checkbox label={copy.allowHidden} bind:checked={layout.allowHidden} />
		<Checkbox label={copy.allowAbsent} bind:checked={layout.allowAbsent} />
	</div>
</fieldset>

<fieldset class="flex min-w-0 flex-col gap-3" disabled={pinned}>
	<legend class="mb-2 text-base font-bold">{copy.connections}</legend>
	<ul class="flex flex-wrap gap-2 empty:hidden" aria-label={copy.connections}>
		{#each layout.edges as edge, index (index)}
			<li
				class="inline-flex min-h-9 items-center rounded-control border border-lb-edge pl-3 text-sm"
			>
				{edge.from}–{edge.to}
				{#if pinned}<span class="w-3"></span>{:else}
					<Button
						variant="quiet"
						size="icon"
						aria-label={admin.removeNamed(`${edge.from}–${edge.to}`)}
						onclick={() => layout.edges.splice(index, 1)}
					>
						<XIcon aria-hidden="true" />
					</Button>
				{/if}
			</li>
		{/each}
	</ul>
	{#if !pinned && layout.keypoints.length > 1}
		<div class="flex flex-wrap items-end gap-3">
			<Field label={copy.from} class="min-w-0 flex-1 basis-32 sm:max-w-52">
				{#snippet control(attrs)}
					<Select {...attrs} bind:value={from}>
						{#each layout.keypoints as point, index (index)}
							<option value={point.name}>{point.name}</option>
						{/each}
					</Select>
				{/snippet}
			</Field>
			<Field label={copy.to} class="min-w-0 flex-1 basis-32 sm:max-w-52">
				{#snippet control(attrs)}
					<Select {...attrs} bind:value={to}>
						{#each layout.keypoints as point, index (index)}
							<option
								value={point.name}
								disabled={point.name === from || connected(from, point.name)}
							>
								{point.name}
							</option>
						{/each}
					</Select>
				{/snippet}
			</Field>
			<Button aria-disabled={!free} onclick={connect}>{copy.connect}</Button>
		</div>
	{/if}
</fieldset>
