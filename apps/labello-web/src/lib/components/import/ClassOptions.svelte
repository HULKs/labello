<script lang="ts">
	import type { ImportAuthority } from '#lib/api/contract.js';
	import {
		repeatedPoint,
		type BoxSource,
		type ClassChoice,
		type ClassEdit,
		type KeypointSource,
		type TemplatePoint
	} from '#lib/import/mapping.js';
	import { importPanel as copy } from '#lib/strings/en.js';
	import { Field, Input, Select } from '#lib/components/ui/field/index.js';

	/** One class's labels and workflows. Closed until someone needs something other than the folder's own. */
	let {
		choice,
		offered,
		onedit
	}: {
		choice: ClassChoice;
		offered: { boxes: BoxSource[]; keypoints: KeypointSource[] };
		onedit: (edit: ClassEdit) => void;
	} = $props();

	const value = (event: Event) => (event.currentTarget as HTMLInputElement).value;
	const named = $derived(choice.keypoints === 'guide' || choice.keypoints === 'template');

	const repeated = $derived(repeatedPoint(choice.points));

	function rename(names: string) {
		const points = names.split(',').flatMap((entry): TemplatePoint[] => {
			const name = entry.trim();
			const known = choice.points.find((point) => point.name === name);
			return name ? [known ?? { name, x: 0.5, y: 0.5 }] : [];
		});
		onedit({ points });
	}

	function place(index: number, position: Partial<TemplatePoint>) {
		onedit({
			points: choice.points.map((point, at) => (at === index ? { ...point, ...position } : point))
		});
	}
</script>

<!-- Stays in view while the class table scrolls sideways on a phone. -->
<details class="sticky left-0 max-w-[calc(100vw-2rem)]">
	<summary class="flex min-h-11 w-fit cursor-pointer items-center text-lb-muted hover:text-lb-ink">
		{copy.classOptions(choice.className)}
	</summary>
	<div class="grid gap-4 pt-1 pb-3 sm:grid-cols-2">
		<Field label={copy.classAuthority} class="sm:col-span-2 sm:w-1/2">
			{#snippet control(attrs)}
				<Select
					{...attrs}
					value={choice.authority ?? ''}
					onchange={(event: Event) =>
						onedit({ authority: (value(event) || undefined) as ImportAuthority | undefined })}
				>
					<option value="">{copy.likeImport}</option>
					<option value="needsReview">{copy.authority.needsReview}</option>
					<option value="final">{copy.authority.final}</option>
				</Select>
			{/snippet}
		</Field>
		{#if offered.boxes.length}
			<Field label={copy.boxes}>
				{#snippet control(attrs)}
					<Select
						{...attrs}
						value={choice.boxes}
						onchange={(event: Event) => onedit({ boxes: value(event) as BoxSource })}
					>
						{#each offered.boxes as source (source)}
							<option value={source}>{copy.boxSources[source]}</option>
						{/each}
					</Select>
				{/snippet}
			</Field>
			{#if choice.boxes !== 'omit'}
				<Field label={copy.boxesWorkflow}>
					{#snippet control(attrs)}
						<Input
							{...attrs}
							value={choice.boxesName}
							onchange={(event: Event) => onedit({ boxesName: value(event) })}
						/>
					{/snippet}
				</Field>
			{/if}
		{/if}
		{#if offered.keypoints.length}
			<Field label={copy.keypoints} class="sm:col-start-1">
				{#snippet control(attrs)}
					<Select
						{...attrs}
						value={choice.keypoints}
						onchange={(event: Event) => onedit({ keypoints: value(event) as KeypointSource })}
					>
						{#each offered.keypoints as source (source)}
							<option value={source}>{copy.keypointSources[source]}</option>
						{/each}
					</Select>
				{/snippet}
			</Field>
			{#if choice.keypoints !== 'omit'}
				<Field label={copy.keypointsWorkflow}>
					{#snippet control(attrs)}
						<Input
							{...attrs}
							value={choice.keypointsName}
							onchange={(event: Event) => onedit({ keypointsName: value(event) })}
						/>
					{/snippet}
				</Field>
			{/if}
			{#if named}
				<Field
					label={copy.keypointNames}
					help={copy.keypointNamesHelp}
					error={repeated ? copy.repeatedKeypoint(repeated) : undefined}
					class="sm:col-span-2"
				>
					{#snippet control(attrs)}
						<Input
							{...attrs}
							value={choice.points.map((point) => point.name).join(', ')}
							onchange={(event: Event) => rename(value(event))}
						/>
					{/snippet}
				</Field>
			{/if}
			{#if choice.keypoints === 'template'}
				<!-- A row is its position: names are what the user edits. -->
				{#each choice.points as point, index (index)}
					{#each ['x', 'y'] as const as axis (axis)}
						<Field label={copy.pointAt(point.name, axis)}>
							{#snippet control(attrs)}
								<Input
									{...attrs}
									type="number"
									min="0"
									max="1"
									step="0.05"
									value={point[axis]}
									onchange={(event: Event) => place(index, { [axis]: Number(value(event)) })}
								/>
							{/snippet}
						</Field>
					{/each}
				{/each}
			{/if}
		{/if}
	</div>
</details>
