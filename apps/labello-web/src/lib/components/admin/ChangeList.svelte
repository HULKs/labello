<script lang="ts">
	import type { Change } from '#lib/admin/configuration.js';
	import { admin } from '#lib/strings/en.js';

	/** Field by field, what is saved and what the staged changes make of it. */
	let {
		heading,
		changes,
		person
	}: { heading: string; changes: readonly Change[]; person: (userId: string) => string } = $props();

	const copy = admin.change;
	const id = $props.id();
	const roles = (value: string) =>
		value
			.split(' ')
			.filter(Boolean)
			.map((role) => admin.roles[role] ?? role)
			.join(', ');
	const value = (change: Change, text: string) =>
		(change.area === 'member' ? roles(text) : text) || copy.empty;
</script>

<section class="flex min-w-0 flex-col gap-2" aria-labelledby="{id}-title">
	<h3 id="{id}-title" class="text-base font-bold">{heading}</h3>
	<ul class="max-h-[40dvh] divide-y divide-lb-rule overflow-y-auto border-y border-lb-rule">
		{#each changes as change, index (index)}
			<li class="flex min-w-0 flex-col gap-0.5 py-2 text-sm">
				<span class="font-semibold wrap-anywhere">
					{copy.label(
						change.area,
						change.area === 'member' ? person(change.subject) : change.subject,
						change.field
					)}
				</span>
				{#if change.before || change.after}
					<span class="wrap-anywhere text-lb-muted">
						<span class="sr-only">{copy.before}:</span>
						{value(change, change.before)}
						<span aria-hidden="true">→</span>
						<span class="sr-only">{copy.after}:</span>
						<span class="text-lb-ink">{value(change, change.after)}</span>
					</span>
				{/if}
			</li>
		{/each}
	</ul>
</section>
