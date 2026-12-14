<script lang="ts">
	import type { Feedback } from '#lib/feedback/feedback.svelte.js';

	let { feedback }: { feedback: Feedback } = $props();
</script>

<!-- Always in the document, so the first message is announced. -->
<div class="sr-only" role="status" aria-live="polite" data-testid="live-polite">
	{feedback.polite}
</div>
<div class="sr-only" role="alert" aria-live="assertive" data-testid="live-assertive">
	{feedback.assertive}
</div>
