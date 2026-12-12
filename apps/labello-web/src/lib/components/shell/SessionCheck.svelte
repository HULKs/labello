<script lang="ts">
	import { shell } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import OutcomeNotice from '#lib/components/work/OutcomeNotice.svelte';

	/**
	 * Shown instead of every account-scoped screen while another tab's session
	 * change is unconfirmed. It names no account: the previous one may be gone
	 * and the next is not known yet.
	 */
	let { failed, retry }: { failed: boolean; retry: () => void } = $props();
	const copy = shell.sessionCheck;
</script>

<div class="p-6" data-testid="session-check">
	{#if failed}
		<OutcomeNotice state="danger" urgent title={copy.failedTitle} body={copy.failedBody}>
			{#snippet actions()}
				<Button onclick={retry}>{copy.retry}</Button>
			{/snippet}
		</OutcomeNotice>
	{:else}
		<OutcomeNotice state="progress" title={copy.title} body={copy.body} />
	{/if}
</div>
