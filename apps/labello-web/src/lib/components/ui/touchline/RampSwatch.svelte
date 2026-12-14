<script lang="ts">
	import { cn } from '#lib/utils.js';

	let {
		level,
		class: className
	}: {
		level: 'done0' | 'done1' | 'done2' | 'done3' | 'out' | 'unknown' | 'unconfigured';
		class?: string;
	} = $props();
</script>

<span
	aria-hidden="true"
	class={cn(
		'block h-2.5 w-3.5 shrink-0 rounded-[2px]',
		level === 'done0' && 'bg-lb-done-0',
		level === 'done1' && 'bg-lb-done-1',
		level === 'done2' && 'bg-lb-done-2',
		level === 'done3' && 'bg-lb-done-3 shadow-[inset_0_0_0_1px_var(--lb-edge)]',
		level === 'out' && 'hatch',
		level === 'unknown' && 'dotted-unknown',
		level === 'unconfigured' && 'bg-lb-sunken',
		className
	)}
></span>
