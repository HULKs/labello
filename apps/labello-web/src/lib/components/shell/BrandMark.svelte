<script lang="ts">
	let { class: className = 'size-6.5' }: { class?: string } = $props();
</script>

<!-- A frame with a touchline under it: the image is the work, completeness is in view. -->
<svg class={className} viewBox="0 0 26 26" aria-hidden="true" fill="none">
	<rect x="3" y="4" width="20" height="14" rx="2" stroke="var(--lb-ink)" stroke-width="1.75" />
	<path d="M8 9h4v4H8z" fill="var(--lb-signal)" />
	<path d="M3 22h11" stroke="var(--lb-done-0)" stroke-width="2.5" />
	<path d="M16 22h3.5" stroke="var(--lb-done-1)" stroke-width="2.5" />
	<path d="M21.5 22H23" stroke="var(--lb-done-2)" stroke-width="2.5" />
</svg>
