<script lang="ts">
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import { Drawer } from '#lib/components/ui/drawer/index.js';

	// Test harness: a Workflow toggle and its drawer, as a work screen wires them.
	let open = $state(false);
	let toggle = $state<HTMLButtonElement | null>(null);
	offerAction('toggleWorkflowPanel', { run: () => (open = !open) });
	offerAction('skip', { run: () => {} });
</script>

<ActionButton id="toggleWorkflowPanel" iconOnly bind:ref={toggle} />
<Drawer
	bind:open
	side="left"
	title="Workflow panel"
	toggleAction="toggleWorkflowPanel"
	returnFocus={() => toggle}
>
	<input aria-label="Filter workflows" />
</Drawer>
