<script lang="ts">
	import type { Feedback } from '#lib/feedback/feedback.svelte.js';
	import { LiveRegions, Toaster } from '#lib/components/ui/toast/index.js';

	// Test harness: the shell's live regions and toasts.
	let { feedback }: { feedback: Feedback } = $props();
</script>

<button>Keep focus here</button>
<LiveRegions {feedback} />
<Toaster {feedback} />
