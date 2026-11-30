<script lang="ts">
	import { untrack } from 'svelte';
	import { provideFeedback, type Feedback } from '#lib/feedback/feedback.svelte.js';
	import { Field, Input, PixelInput } from '#lib/components/ui/field/index.js';
	import { LiveRegions } from '#lib/components/ui/toast/index.js';

	// Test harness: a text field and a pixel field with optional messages. With
	// `validate`, the class name field reports an empty name as it is edited.
	let {
		error,
		warning,
		value = $bindable(10),
		validate = false,
		feedback
	}: {
		error?: string;
		warning?: string;
		value?: number;
		validate?: boolean;
		feedback?: Feedback;
	} = $props();

	// Context is fixed at mount, like the shell's.
	const shell = untrack(() => feedback);
	if (shell) provideFeedback(shell);
	let name = $state('Robt');
	const nameError = $derived(
		error ?? (validate && name.trim() === '' ? 'Enter a class name.' : undefined)
	);
</script>

<Field label="Class name" help="Shown to annotators." error={nameError} {warning} required>
	{#snippet control(attrs)}<Input {...attrs} bind:value={name} />{/snippet}
</Field>
<Field label="Width">
	{#snippet control(attrs)}<PixelInput {...attrs} bind:value max={20} />{/snippet}
</Field>
{#if shell}<LiveRegions feedback={shell} />{/if}
