<script lang="ts">
	import { Field, Input, PixelInput } from '#lib/components/ui/field/index.js';

	// Test harness: a text field and a pixel field with optional messages.
	let {
		error,
		warning,
		value = $bindable(10)
	}: { error?: string; warning?: string; value?: number } = $props();
</script>

<Field label="Class name" help="Shown to annotators." {error} {warning} required>
	{#snippet control(attrs)}<Input {...attrs} value="Robt" />{/snippet}
</Field>
<Field label="Width">
	{#snippet control(attrs)}<PixelInput {...attrs} bind:value max={20} />{/snippet}
</Field>
