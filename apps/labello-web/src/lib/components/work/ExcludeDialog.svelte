<script lang="ts">
	import { untrack } from 'svelte';
	import type { ExclusionCategory } from '#lib/api/contract.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Dialog } from '#lib/components/ui/dialog/index.js';
	import { Field, Select } from '#lib/components/ui/field/index.js';
	import { comparison, guide, ui } from '#lib/strings/en.js';
	import { commentLimit, utf8Length } from '#lib/work/review.js';

	/**
	 * Why a source box gets no pose (MIG-09): a category, and a note that Other
	 * requires. Nothing is recorded until the workspace's confirmExclusion runs.
	 */
	let {
		open = $bindable(false),
		body,
		initial,
		choice = $bindable(),
		problem = $bindable()
	}: {
		open?: boolean;
		body: string;
		/** The reason already saved or proposed, when it is being changed. */
		initial?: { reason: ExclusionCategory; note?: string | null };
		/** The exclusion as entered, once it is complete. */
		choice: { reason: ExclusionCategory; note: string | null } | undefined;
		/** What is still missing. */
		problem: string | undefined;
	} = $props();

	const copy = guide.exclude;
	const reasons = Object.entries(comparison.disposition.reasons) as [ExclusionCategory, string][];

	let reason = $state('');
	let note = $state('');
	$effect(() => {
		if (!open) return;
		untrack(() => {
			reason = initial?.reason ?? '';
			note = initial?.note ?? '';
		});
	});

	const used = $derived(utf8Length(note.trim()));
	const tooLong = $derived(used > commentLimit);
	const noteMissing = $derived(reason === 'other' && !note.trim());
	$effect(() => {
		problem = !reason
			? copy.choose
			: noteMissing
				? copy.noteRequiredHelp
				: tooLong
					? copy.noteTooLong(commentLimit)
					: undefined;
		choice = problem
			? undefined
			: { reason: reason as ExclusionCategory, note: note.trim() || null };
	});
</script>

<Dialog bind:open title={copy.title} description={body}>
	<Field label={copy.category} required>
		{#snippet control(attrs)}
			<Select {...attrs} bind:value={reason}>
				<option value="" disabled>{copy.choose}</option>
				{#each reasons as [value, label] (value)}
					<option {value}>{label}</option>
				{/each}
			</Select>
		{/snippet}
	</Field>
	<Field
		label={copy.note}
		required={reason === 'other'}
		help={reason === 'other' ? copy.noteRequiredHelp : copy.noteHelp(used, commentLimit)}
		error={tooLong ? copy.noteTooLong(commentLimit) : undefined}
	>
		{#snippet control(attrs)}
			<textarea
				{...attrs}
				bind:value={note}
				class="min-h-20 w-full rounded-control border border-input bg-lb-sunken p-3 text-base text-lb-ink aria-invalid:border-2 aria-invalid:border-lb-danger"
			></textarea>
		{/snippet}
	</Field>
	{#snippet footer()}
		<Button onclick={() => (open = false)}>{ui.cancel}</Button>
		<ActionButton id="confirmExclusion" variant="primary" label={copy.confirm} />
	{/snippet}
</Dialog>
