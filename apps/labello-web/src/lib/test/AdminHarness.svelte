<script lang="ts">
	import { untrack, type Component } from 'svelte';
	import {
		provideConfiguration,
		type ConfigurationEditor
	} from '#lib/admin/configuration-editor.svelte.js';

	/** Mounts an admin section on a staged configuration. Use inside `DataHarness`. */
	let {
		component,
		inner,
		editor
	}: { component: Component<never>; inner: Record<string, unknown>; editor: ConfigurationEditor } =
		$props();

	provideConfiguration(() => untrack(() => editor));
	const Inner = $derived(component as unknown as Component<Record<string, unknown>>);
</script>

<Inner {...inner} />
