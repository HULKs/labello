<script lang="ts">
	/** A quiet initials disc. Photos come with presence (package 26 consumers). */
	let { name }: { name: string } = $props();
	const initials = $derived(
		name
			.split(/[\s._-]+/)
			.filter(Boolean)
			.slice(0, 2)
			.map((part) => part[0]?.toUpperCase() ?? '')
			.join('') || '?'
	);
</script>

<span
	class="grid size-7 shrink-0 place-items-center rounded-full bg-lb-raised text-xs font-bold text-lb-ink ring-1 ring-lb-edge"
	aria-hidden="true"
>
	{initials}
</span>
