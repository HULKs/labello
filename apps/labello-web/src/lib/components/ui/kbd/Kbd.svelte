<script lang="ts">
	import { formatChord, isApplePlatform, type Chord } from '#lib/actions/chords.js';
	import { cn } from '#lib/utils.js';

	let {
		chord,
		apple = isApplePlatform(),
		class: className
	}: { chord: Chord; apple?: boolean; class?: string } = $props();
</script>

<!-- The shortcut is part of the accessible description, never the name. -->
<kbd
	aria-hidden="true"
	class={cn(
		'inline-flex h-5 min-w-5 items-center justify-center rounded-mark border border-current px-1.5 text-xs leading-none font-semibold whitespace-nowrap opacity-75',
		className
	)}
>
	{chord.key === 'Space' ? '␣' : formatChord(chord, apple)}
</kbd>
