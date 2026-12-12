<script lang="ts">
	import type { HTMLInputAttributes } from 'svelte/elements';
	import { cn } from '#lib/utils.js';

	let {
		value = $bindable(),
		class: className,
		ref = $bindable(null),
		...rest
	}: Omit<HTMLInputAttributes, 'value'> & {
		value?: string | number | null;
		ref?: HTMLInputElement | null;
	} = $props();
</script>

<input
	bind:this={ref}
	bind:value
	class={cn(
		'h-11 w-full min-w-0 rounded-control border border-input bg-lb-sunken px-3 text-base text-lb-ink placeholder:text-lb-faint disabled:text-lb-faint aria-invalid:border-2 aria-invalid:border-lb-danger',
		className
	)}
	{...rest}
/>
