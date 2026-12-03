<script lang="ts">
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { useConfiguration } from '#lib/admin/configuration-editor.svelte.js';
	import {
		newId,
		newWorkflow,
		nextColor,
		removeClass,
		type LabelClass
	} from '#lib/admin/configuration.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { ClassGlyph } from '#lib/components/ui/class-chip/index.js';
	import { ConfirmDialog } from '#lib/components/ui/dialog/index.js';
	import { Checkbox, Field, Input } from '#lib/components/ui/field/index.js';
	import { glyphFor } from '#lib/design/palette.js';
	import { admin } from '#lib/strings/en.js';
	import { errorText } from './errors.js';

	const copy = admin.schema;
	const configuration = useConfiguration();
	const editor = $derived(configuration());
	const config = $derived(editor.staged!);

	let name = $state('');
	let boxes = $state(true);
	let poses = $state(false);

	function addWorkflow(owner: LabelClass, type: 'bounding_box' | 'skeleton') {
		const label = owner.name || owner.classId;
		const boxed = type === 'bounding_box';
		config.tasks.push(
			newWorkflow(config, owner, type, {
				name: boxed ? copy.boxWorkflow(label) : copy.poseWorkflow(label),
				instructions: boxed ? copy.boxInstructions(label) : copy.poseInstructions(label)
			})
		);
	}

	function add(event: SubmitEvent) {
		event.preventDefault();
		const label = name.trim();
		if (!label) return;
		const owner: LabelClass = {
			classId: newId(
				label,
				config.labelClasses.map((entry) => entry.classId)
			),
			name: label,
			color: nextColor(config.labelClasses),
			description: null
		};
		config.labelClasses.push(owner);
		if (boxes) addWorkflow(owner, 'bounding_box');
		if (poses) addWorkflow(owner, 'skeleton');
		name = '';
	}

	let removing = $state.raw<LabelClass>();
	const users = (classId: string) =>
		config.tasks.filter((task) => task.classIds.includes(classId)).length;
	const missing = (classId: string) =>
		(['bounding_box', 'skeleton'] as const).filter(
			(type) =>
				!config.tasks.some((task) => task.annotationType === type && task.classIds[0] === classId)
		);
	const nearest = (index: number) => editor.errorAt(`labelClasses[${index}].color`)?.params.nearest;
</script>

<section class="flex flex-col gap-4" aria-labelledby="schema-classes">
	<h2 id="schema-classes" class="text-2xl font-bold">{copy.classes}</h2>
	{#if !config.labelClasses.length}<p class="text-lb-muted">{copy.noClasses}</p>{/if}
	<ul class="divide-y divide-lb-rule border-y border-lb-rule empty:hidden">
		{#each config.labelClasses as entry, index (entry.classId)}
			{@const path = `labelClasses[${index}]`}
			<li
				class="flex flex-wrap items-start gap-x-4 gap-y-3 py-4"
				data-class-row={entry.classId}
				aria-label={entry.name || entry.classId}
			>
				<Field
					label={copy.className}
					error={errorText(editor, `${path}.name`)}
					class="min-w-0 flex-1 basis-44"
				>
					{#snippet control(attrs)}<Input {...attrs} bind:value={entry.name} />{/snippet}
				</Field>
				<Field
					label={copy.color}
					error={errorText(editor, `${path}.color`)}
					class="min-w-0 basis-52"
				>
					{#snippet control(attrs)}
						<span class="flex items-center gap-2">
							<ClassGlyph shape={glyphFor(index)} color={entry.color} />
							<Input
								{...attrs}
								bind:value={entry.color}
								class="w-28 font-mono"
								spellcheck="false"
								autocomplete="off"
							/>
							<input
								type="color"
								class="size-11 shrink-0 rounded-control border border-input bg-lb-sunken p-1"
								aria-label={copy.pickColor(entry.name)}
								bind:value={
									() =>
										/^#[0-9a-f]{6}$/i.test(entry.color) ? entry.color.toLowerCase() : '#000000',
									(color) => (entry.color = color)
								}
							/>
						</span>
					{/snippet}
					{#snippet fix()}
						{@const color = nearest(index)}
						{#if color}
							<Button size="sm" onclick={() => (entry.color = color)}>
								<ClassGlyph shape={glyphFor(index)} {color} />{admin.useColor(color)}
							</Button>
						{/if}
					{/snippet}
				</Field>
				<Field label={copy.description} class="min-w-0 flex-1 basis-56">
					{#snippet control(attrs)}
						<Input
							{...attrs}
							bind:value={
								() => entry.description ?? '',
								(text) => (entry.description = `${text ?? ''}` || null)
							}
						/>
					{/snippet}
				</Field>
				<Button
					variant="quiet"
					size="icon"
					class="sm:mt-[1.6rem]"
					aria-label={admin.removeNamed(entry.name || entry.classId)}
					onclick={() => (removing = entry)}
				>
					<Trash2Icon class="size-5" strokeWidth={1.75} aria-hidden="true" />
				</Button>
				{#if missing(entry.classId).length}
					<div class="flex basis-full flex-wrap gap-2">
						{#each missing(entry.classId) as type (type)}
							<Button size="sm" variant="quiet" onclick={() => addWorkflow(entry, type)}>
								{copy.addWorkflow(copy.kinds[type]!, entry.name)}
							</Button>
						{/each}
					</div>
				{/if}
			</li>
		{/each}
	</ul>
	<form class="flex flex-wrap items-end gap-x-5 gap-y-2" onsubmit={add} aria-label={copy.addClass}>
		<Field label={copy.newClassName} class="min-w-0 flex-1 basis-52 sm:max-w-80">
			{#snippet control(attrs)}<Input {...attrs} bind:value={name} autocomplete="off" />{/snippet}
		</Field>
		<div role="group" aria-label={copy.start} class="flex gap-5">
			<Checkbox label={copy.boxes} bind:checked={boxes} />
			<Checkbox label={copy.poses} bind:checked={poses} />
		</div>
		<Button type="submit">{copy.addClass}</Button>
	</form>
</section>

<ConfirmDialog
	bind:open={() => !!removing, (open) => !open && (removing = undefined)}
	title={copy.removeClass.title(removing?.name ?? '')}
	description="{copy.removeClass.body(removing ? users(removing.classId) : 0)} {copy.unsavedOnly}"
	confirmLabel={admin.remove}
	onConfirm={() => removing && removeClass(config, removing.classId)}
/>
