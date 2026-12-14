<script lang="ts">
	import { Segmented } from '#lib/components/ui/segmented/index.js';
	import { comparison as copy } from '#lib/strings/en.js';
	import { comparisonModes, type ComparisonMode, type ComparisonState } from './state.svelte.js';

	/**
	 * Proposed, Original and Overlay as one segmented control (A5): arrow
	 * keys move the selection, O switches to the original and back.
	 */
	let {
		state,
		hideLabel = true,
		class: className
	}: { state: ComparisonState; hideLabel?: boolean; class?: string } = $props();

	const options = comparisonModes.map((mode) => ({ value: mode, label: copy.modes[mode] }));
</script>

<Segmented
	label={`${copy.label} (O)`}
	{hideLabel}
	{options}
	value={state.mode}
	onValueChange={(mode: ComparisonMode) => state.set(mode)}
	class={className}
/>
