<script lang="ts">
	import { actionCopy, settings as copy } from '#lib/strings/en.js';
	import { catalog, type BindingId } from '#lib/actions/catalog.js';
	import {
		chordFromEvent,
		chordFromMouse,
		formatChord,
		parseChord,
		spokenChord,
		type Chord
	} from '#lib/actions/chords.js';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox, Field, Input, Select } from '#lib/components/ui/field/index.js';
	import { useFeedback } from '#lib/feedback/feedback.svelte.js';
	import {
		bindings,
		defaultChord,
		recordable,
		usePreferences
	} from '#lib/settings/preferences.svelte.js';

	/** Shortcuts and preferences of the signed-in account (ADM-33, ADM-37, ADM-38). */
	let { failed, retry }: { failed: boolean; retry: () => void } = $props();

	const preferences = usePreferences();
	const feedback = useFeedback();
	const actions = offerAction('savePreferences', {
		run: () => void preferences.save().then((done) => done && feedback.toast(copy.saved)),
		enabled: () => preferences.dirty && !preferences.saving && !preferences.conflicts.length,
		disabledReason: () => (preferences.conflicts.length ? copy.blocked : copy.clean)
	});

	let theme = $state(window.labelloTheme.current());
	let search = $state('');
	let onlyConflicts = $state(false);
	let recording = $state<BindingId>();
	/** Space was recorded: its release must not press the button again. */
	let releasing = false;

	const name = (id: BindingId) =>
		id === 'next_image'
			? copy.primaryDecision
			: actionCopy[bindings.find((entry) => entry.id === id)!.actions[0]!].label;

	/** The other names a binding's key answers to at the same time. */
	function clashes(id: BindingId): string[] {
		const found = preferences.conflicts.flatMap(([a, b]) => {
			const [left, right] = [catalog[a], catalog[b]];
			if (left.binding === id) return [right.binding ? name(right.binding) : right.label];
			return right.binding === id ? [left.binding ? name(left.binding) : left.label] : [];
		});
		return [...new Set(found)];
	}
	const conflicting = $derived(bindings.filter(({ id }) => clashes(id).length).length);
	const groups = $derived.by(() => {
		const words = search.toLowerCase().trim();
		const shown = bindings.filter(({ id, actions: ids }) => {
			if (onlyConflicts && conflicting && !clashes(id).length) return false;
			const chord = parseChord(preferences.chord(id));
			return [
				name(id),
				copy.groups[catalog[ids[0]!].group] ?? '',
				formatChord(chord, actions.apple),
				spokenChord(chord, actions.apple),
				...ids.map((action) => catalog[action].label)
			].some((text) => text.toLowerCase().includes(words));
		});
		return [...Map.groupBy(shown, ({ actions: ids }) => catalog[ids[0]!].group)];
	});

	function record(id: BindingId, chord: Chord | undefined) {
		if (!chord || !recordable(chord)) return;
		preferences.bind(id, chord);
		releasing = chord.key === 'Space';
		recording = undefined;
	}

	function onkeydown(event: KeyboardEvent, id: BindingId) {
		if (recording !== id || event.key === 'Tab') return;
		event.preventDefault();
		event.stopPropagation();
		if (event.key === 'Escape') recording = undefined;
		else record(id, chordFromEvent(event, actions.apple));
	}

	function onmouse(event: MouseEvent, id: BindingId) {
		const chord = chordFromMouse(event, actions.apple);
		if (recording !== id || !chord) return;
		event.preventDefault();
		event.stopPropagation();
		record(id, chord);
	}
</script>

<svelte:window onstorage={() => (theme = window.labelloTheme.current())} />

<Field label={copy.theme} help={copy.themeHelp} class="mb-8 max-w-60">
	{#snippet control(attrs)}
		<Select
			{...attrs}
			value={theme}
			onchange={(event: Event & { currentTarget: HTMLSelectElement }) => {
				theme = window.labelloTheme.select(event.currentTarget.value);
				event.currentTarget.value = theme;
			}}
		>
			{#each Object.entries(window.labelloTheme.choices) as [id, label] (id)}
				<option value={id}>{label}</option>
			{/each}
		</Select>
	{/snippet}
</Field>

{#if preferences.staged}
	{@const staged = preferences.staged}
	<div class="flex flex-col gap-10" data-testid="settings-panel">
		<section class="flex flex-col gap-4" aria-labelledby="settings-work">
			<h3 id="settings-work" class="text-lg font-bold">{copy.work}</h3>
			<div>
				<Checkbox
					label={copy.continueLabel}
					bind:checked={
						() => !!staged.continueWithOtherWorkflows,
						(on) => (staged.continueWithOtherWorkflows = on)
					}
				/>
				<p class="text-sm text-lb-muted">{copy.continueHelp}</p>
			</div>
			<Field label={copy.pan} class="max-w-60">
				{#snippet control(attrs)}
					<Select
						{...attrs}
						bind:value={
							() => staged.panDragModifier ?? 'control',
							(value) => (staged.panDragModifier = value as typeof staged.panDragModifier)
						}
					>
						{#each Object.entries(copy.modifiers) as [value, label] (value)}
							<option {value}>{label}</option>
						{/each}
					</Select>
				{/snippet}
			</Field>
		</section>

		<section class="flex flex-col gap-4" aria-labelledby="settings-shortcuts">
			<h3 id="settings-shortcuts" class="text-lg font-bold">{copy.shortcuts}</h3>
			<div class="flex flex-wrap items-end gap-x-6 gap-y-2">
				<Field label={copy.search} class="min-w-0 flex-1 basis-56">
					{#snippet control(attrs)}
						<Input {...attrs} type="search" bind:value={search} autocomplete="off" />
					{/snippet}
				</Field>
				{#if conflicting}
					<Checkbox label={copy.conflictsOnly(conflicting)} bind:checked={onlyConflicts} />
				{/if}
				<Button variant="quiet" onclick={() => preferences.resetAll()}>{copy.resetAll}</Button>
			</div>
			{#if !groups.length}<p class="text-lb-muted" role="status">{copy.noMatch}</p>{/if}
			{#each groups as [group, entries] (group)}
				<section class="flex flex-col" aria-labelledby="settings-{group}">
					<h4
						id="settings-{group}"
						class="border-b border-lb-rule pb-1 text-sm font-semibold text-lb-muted"
					>
						{copy.groups[group]}
					</h4>
					<ul class="divide-y divide-lb-rule">
						{#each entries as { id } (id)}
							{@const chord = parseChord(preferences.chord(id))}
							{@const others = clashes(id)}
							<li class="flex flex-wrap items-center gap-x-3 py-1" data-binding={id}>
								<span class="min-w-0 flex-1 basis-40">{name(id)}</span>
								{#if preferences.chord(id) !== defaultChord(id)}
									<Button
										variant="quiet"
										size="sm"
										aria-label={copy.reset(name(id))}
										onclick={() => preferences.bind(id, parseChord(defaultChord(id)))}
									>
										{formatChord(parseChord(defaultChord(id)), actions.apple)}
										<span aria-hidden="true">↺</span>
									</Button>
								{/if}
								<Button
									class="min-w-28 font-mono"
									aria-label={recording === id
										? copy.recordingHelp
										: copy.change(name(id), spokenChord(chord, actions.apple))}
									aria-invalid={others.length ? 'true' : undefined}
									aria-describedby={others.length ? `conflict-${id}` : undefined}
									onclick={() => (recording = recording === id ? undefined : id)}
									onkeydown={(event: KeyboardEvent) => onkeydown(event, id)}
									onkeyup={(event: KeyboardEvent) => {
										if (releasing && event.key === ' ') event.preventDefault();
										releasing = false;
									}}
									onmouseup={(event: MouseEvent) => onmouse(event, id)}
									oncontextmenu={(event: MouseEvent) => event.preventDefault()}
									onblur={() => recording === id && (recording = undefined)}
								>
									{recording === id ? copy.recording : formatChord(chord, actions.apple)}
								</Button>
								{#if recording === id}
									<p class="basis-full text-right text-sm text-lb-muted">{copy.recordingHelp}</p>
								{:else if others.length}
									<p id="conflict-{id}" class="basis-full text-right text-sm text-lb-danger">
										{copy.conflict(others.join(', '))}
									</p>
								{/if}
							</li>
						{/each}
					</ul>
				</section>
			{/each}
		</section>
	</div>
	{#if preferences.dirty}
		<div
			class="sticky -bottom-6 -mx-5 mt-6 -mb-6 flex flex-wrap items-center gap-3 border-t border-lb-edge bg-lb-surface px-5 py-2 sm:-mx-6 sm:px-6"
		>
			<p class="min-w-0 flex-1 basis-40 text-sm" role="status">
				{#if preferences.failed && !preferences.saving}<span class="text-lb-danger">
						{copy.failed}
					</span>
				{:else if preferences.conflicts.length}<span class="text-lb-danger">{copy.blocked}</span>
				{:else}{copy.unsaved}{/if}
			</p>
			<Button
				variant="quiet"
				aria-disabled={preferences.saving}
				onclick={() => !preferences.saving && void preferences.discard()}
			>
				{copy.discard}
			</Button>
			<ActionButton
				id="savePreferences"
				variant="primary"
				busy={preferences.saving}
				showShortcut={false}
			/>
		</div>
	{/if}
{:else if failed}
	<p class="flex flex-wrap items-center gap-4 text-lb-danger" role="alert">
		{copy.loadFailed}
		<Button onclick={retry}>{copy.retry}</Button>
	</p>
{/if}
