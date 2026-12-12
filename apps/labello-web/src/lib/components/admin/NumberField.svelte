<script lang="ts">
	import { Field, Input } from '#lib/components/ui/field/index.js';
	import { useConfiguration } from '#lib/admin/configuration-editor.svelte.js';
	import { errorText } from './errors.js';

	/** A number at a configuration path, with the server's range as its message. */
	let {
		label,
		help,
		path,
		value = $bindable(),
		min,
		max,
		step = 1
	}: {
		label: string;
		help?: string;
		path: string;
		value: number | string | null | undefined;
		min: number;
		max: number;
		step?: number | 'any';
	} = $props();
	const configuration = useConfiguration();
</script>

<Field {label} {help} error={errorText(configuration(), path)}>
	{#snippet control(attrs)}
		<Input
			{...attrs}
			type="number"
			inputmode="decimal"
			{min}
			{max}
			{step}
			class="max-w-40"
			bind:value
		/>
	{/snippet}
</Field>
