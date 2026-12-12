<script lang="ts">
	import { useShell } from '#lib/app-context.js';
	import { account as copy, ui } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { StateGlyph } from '#lib/components/ui/state/index.js';

	/** Tells the user about an account change another tab made. */
	const shell = useShell();
	const notice = $derived(shell.identity.notice);
	const text = $derived(
		notice?.kind === 'switched' ? copy.switched(notice.previousName, notice.nextName) : undefined
	);
</script>

{#if text}
	<div
		class="flex items-start gap-3 border-b border-lb-rule bg-lb-surface px-4 py-3"
		role="status"
		data-testid="account-notice"
	>
		<span class="mt-0.5"><StateGlyph state="warning" /></span>
		<div class="flex min-w-0 flex-1 flex-col gap-0.5">
			<p class="font-semibold text-lb-ink">{text.title}</p>
			<p class="text-sm text-lb-muted">{text.body}</p>
		</div>
		<Button variant="quiet" size="sm" onclick={() => shell.identity.dismissNotice()}>
			{ui.dismiss}
		</Button>
	</div>
{/if}
