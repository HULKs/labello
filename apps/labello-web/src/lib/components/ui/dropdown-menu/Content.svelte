<script lang="ts">
	import { DropdownMenu } from 'bits-ui';
	import { cn } from '#lib/utils.js';

	let { class: className, sideOffset = 6, children, ...rest }: DropdownMenu.ContentProps = $props();
</script>

<DropdownMenu.Portal>
	<!-- Menus block workspace shortcuts while open (no data-shortcut-scope). -->
	<DropdownMenu.Content
		{sideOffset}
		collisionPadding={8}
		class={cn(
			'motion-fade z-50 max-h-(--bits-dropdown-menu-content-available-height) min-w-56 overflow-y-auto rounded-panel bg-popover p-1 text-popover-foreground shadow-float outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0',
			className
		)}
		{...rest}
	>
		{@render children?.()}
	</DropdownMenu.Content>
</DropdownMenu.Portal>
