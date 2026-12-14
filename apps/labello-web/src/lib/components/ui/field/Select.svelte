<script lang="ts">
	import type { HTMLSelectAttributes } from 'svelte/elements';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import { cn } from '#lib/utils.js';

	let {
		value = $bindable(),
		class: className,
		children,
		...rest
	}: Omit<HTMLSelectAttributes, 'value'> & { value?: string } = $props();
</script>

<!-- A native select: the platform picker on touch, typeahead on desktop. -->
<div class={cn('relative min-w-0', className)}>
	<select
		bind:value
		class="h-11 w-full min-w-0 appearance-none rounded-control border border-input bg-lb-sunken pr-10 pl-3 text-base text-lb-ink aria-invalid:border-2 aria-invalid:border-lb-danger"
		{...rest}
	>
		{@render children?.()}
	</select>
	<ChevronDownIcon
		class="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-lb-muted"
		strokeWidth={1.75}
		aria-hidden="true"
	/>
</div>
