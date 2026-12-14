<script lang="ts">
	import type { HTMLTextareaAttributes } from 'svelte/elements';
	import { cn } from '#lib/utils.js';

	let {
		value = $bindable(),
		class: className,
		...rest
	}: Omit<HTMLTextareaAttributes, 'value'> & { value?: string | null } = $props();
</script>

<textarea
	bind:value
	class={cn(
		'min-h-20 w-full rounded-control border border-input bg-lb-sunken p-3 text-base text-lb-ink placeholder:text-lb-faint disabled:text-lb-faint aria-invalid:border-2 aria-invalid:border-lb-danger',
		className
	)}
	{...rest}></textarea>
