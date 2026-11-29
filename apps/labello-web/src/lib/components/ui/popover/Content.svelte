<script lang="ts">
	import { Popover } from 'bits-ui';
	import { cn } from '#lib/utils.js';

	let { class: className, sideOffset = 8, children, ...rest }: Popover.ContentProps = $props();
</script>

<Popover.Portal>
	<Popover.Content
		{sideOffset}
		collisionPadding={16}
		class={cn(
			'motion-fade z-50 w-[min(21.25rem,calc(100vw-2rem))] rounded-panel bg-popover p-4 text-popover-foreground shadow-float outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0',
			className
		)}
		{...rest}
	>
		{@render children?.()}
	</Popover.Content>
</Popover.Portal>
