<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import { useConfiguration } from '#lib/admin/configuration-editor.svelte.js';
	import type { ConfigurationSection } from '#lib/admin/configuration.js';
	import { buttonVariants } from '#lib/components/ui/button/variants.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import { StateGlyph } from '#lib/components/ui/state/index.js';
	import { adminSections, isAdminSection, type AdminSection } from '#lib/navigation/access.js';
	import { admin as copy, pending } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';

	/** The admin sections: a list beside the panel on Wide, one menu below that. */
	let { datasetId }: { datasetId: string } = $props();
	const configuration = useConfiguration();

	const current = $derived(
		isAdminSection(page.params.section ?? '') ? (page.params.section as AdminSection) : undefined
	);
	const href = (section: AdminSection) =>
		resolve('/datasets/[datasetId]/admin/[section=adminSection]', { datasetId, section });
	const errors = (section: AdminSection) =>
		configuration().errorsIn(section as ConfigurationSection).length;
</script>

<nav aria-label={copy.sections} class="px-4 pt-4 sm:px-6 xl:px-0 xl:pt-10">
	<ul class="sticky top-6 hidden flex-col xl:flex">
		{#each adminSections as section (section)}
			{@const count = errors(section)}
			<li>
				<a
					href={href(section)}
					aria-current={section === current ? 'page' : undefined}
					class={cn(
						'flex min-h-11 items-center justify-between gap-2 border-l-4 px-4 font-semibold hover:text-lb-ink',
						section === current
							? 'border-lb-signal text-lb-ink'
							: 'border-transparent text-lb-muted'
					)}
				>
					{pending.adminSections[section]}
					{#if count}
						<span class="inline-flex">
							<StateGlyph state="danger" class="size-4" /><span class="sr-only">
								{copy.fieldsToFix(count)}
							</span>
						</span>
					{/if}
				</a>
			</li>
		{/each}
	</ul>
	<div class="xl:hidden">
		<DropdownMenu.Root>
			<DropdownMenu.Trigger
				class={buttonVariants({ variant: 'secondary', class: 'w-full justify-between sm:w-64' })}
				aria-label={copy.sectionMenu(current ? pending.adminSections[current] : '')}
			>
				{current ? pending.adminSections[current] : ''}
				<ChevronDownIcon aria-hidden="true" />
			</DropdownMenu.Trigger>
			<DropdownMenu.Content align="start">
				{#each adminSections as section (section)}
					<DropdownMenu.Item onSelect={() => void goto(href(section))}>
						{pending.adminSections[section]}
					</DropdownMenu.Item>
				{/each}
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	</div>
</nav>
