<script lang="ts">
	import { useShell } from '#lib/app-context.js';
	import { connection } from '#lib/strings/en.js';
	import { buttonVariants } from '#lib/components/ui/button/variants.js';
	import * as Popover from '#lib/components/ui/popover/index.js';

	/**
	 * "Connected" means the session event stream is open (AUTH-23). The dot's
	 * shape carries the state with its word, never its colour alone.
	 */
	const shell = useShell();
	const status = $derived(shell.stream.status);
	const notice = $derived(connection.status[status]);
</script>

<Popover.Root>
	<Popover.Trigger
		class={buttonVariants({ variant: 'quiet', size: 'icon' })}
		aria-label={connection.label(notice.title)}
		data-connection={status}
	>
		<svg class="size-[18px]" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
			<circle cx="9" cy="9" r="8.5" class="fill-lb-surface stroke-lb-edge" />
			{#if status === 'connected'}
				<circle cx="9" cy="9" r="5" class="fill-lb-ink" />
			{:else}
				{#if status === 'reconnecting'}
					<path d="M9 4.75a4.25 4.25 0 0 0 0 8.5Z" class="fill-lb-muted" />
				{/if}
				<circle
					cx="9"
					cy="9"
					r="4.25"
					fill="none"
					stroke-width="1.5"
					class={status === 'offline' ? 'stroke-lb-danger' : 'stroke-lb-muted'}
				/>
			{/if}
		</svg>
	</Popover.Trigger>
	<Popover.Content class="flex flex-col gap-1.5" aria-labelledby="connection-title">
		<h2 id="connection-title" class="text-base font-semibold text-lb-ink">{notice.title}</h2>
		<p class="text-sm text-lb-muted">{notice.body}</p>
	</Popover.Content>
</Popover.Root>
