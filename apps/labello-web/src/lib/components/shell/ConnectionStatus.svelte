<script lang="ts">
	import { useShell } from '#lib/app-context.js';
	import type { StreamStatus } from '#lib/live/stream.svelte.js';
	import { connection } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import { buttonVariants } from '#lib/components/ui/button/variants.js';
	import * as Popover from '#lib/components/ui/popover/index.js';

	/**
	 * "Connected" means the session event stream is open (AUTH-23). The dot's
	 * shape carries the state with its word, never its colour alone.
	 */
	const shell = useShell();
	const status = $derived(shell.stream.status);
	const notice = $derived(connection.status[status]);

	const shape: Record<StreamStatus, string> = {
		connected: 'bg-lb-ink',
		connecting: 'border-[1.5px] border-lb-muted',
		reconnecting:
			'border-[1.5px] border-lb-muted bg-[linear-gradient(90deg,var(--lb-ink-muted)_50%,transparent_50%)]',
		offline: 'border-[1.5px] border-lb-danger'
	};
</script>

<Popover.Root>
	<Popover.Trigger
		class={buttonVariants({ variant: 'quiet', size: 'icon' })}
		aria-label={connection.label(notice.title)}
		data-connection={status}
	>
		<span
			class={cn(
				'block size-2.5 rounded-full shadow-[0_0_0_3px_var(--lb-surface),0_0_0_4px_var(--lb-edge)]',
				shape[status]
			)}
			aria-hidden="true"
		></span>
	</Popover.Trigger>
	<Popover.Content class="flex flex-col gap-1.5" aria-labelledby="connection-title">
		<h2 id="connection-title" class="text-base font-semibold text-lb-ink">{notice.title}</h2>
		<p class="text-sm text-lb-muted">{notice.body}</p>
	</Popover.Content>
</Popover.Root>
