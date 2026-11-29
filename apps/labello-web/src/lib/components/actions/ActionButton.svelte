<script lang="ts">
	import type { Snippet } from 'svelte';
	import { mergeProps } from 'bits-ui';
	import { catalog, type ActionId } from '#lib/actions/catalog.js';
	import { ariaChord, formatChord, spokenChord } from '#lib/actions/chords.js';
	import { useActions } from '#lib/actions/registry.svelte.js';
	import { ui } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import {
		buttonVariants,
		type ButtonSize,
		type ButtonVariant
	} from '#lib/components/ui/button/variants.js';
	import { Kbd } from '#lib/components/ui/kbd/index.js';
	import { Tooltip } from '#lib/components/ui/tooltip/index.js';

	/**
	 * A button for one catalogue action. Its name, shortcut and availability come
	 * from the catalogue and the registry, so it says what the More menu, command
	 * search and the keyboard do. Unavailable stays focusable (`aria-disabled`)
	 * so a held Space cannot fall through to a second decision.
	 */
	let {
		id,
		variant = 'secondary',
		size = 'default',
		icon,
		iconOnly = false,
		busy = false,
		showShortcut = true,
		describedBy,
		class: className,
		ref = $bindable(null),
		...rest
	}: {
		id: ActionId;
		variant?: ButtonVariant;
		size?: ButtonSize;
		icon?: Snippet;
		/** Show only the icon; the label becomes the accessible name and tooltip. */
		iconOnly?: boolean;
		/** A submission is in flight: keep the label, show the progress underline. */
		busy?: boolean;
		showShortcut?: boolean;
		/** IDs of visible text that explains the button, read before the shortcut. */
		describedBy?: string;
		class?: string;
		ref?: HTMLButtonElement | null;
		[key: `data-${string}`]: unknown;
	} = $props();

	const actions = useActions();
	const action = $derived(catalog[id]);
	const available = $derived(actions.describe(id));
	const chords = $derived(actions.shortcuts(id));
	const enabled = $derived(!!available?.enabled && !busy);
	const reason = $derived(available?.disabledReason);
	const uid = $props.id();
	const describedby = $derived(
		[
			describedBy,
			reason && !describedBy ? `${uid}-reason` : undefined,
			chords.length ? `${uid}-keys` : undefined
		]
			.filter(Boolean)
			.join(' ') || undefined
	);
	const tooltip = $derived(
		chords[0] ? `${action.label} (${formatChord(chords[0], actions.apple)})` : action.label
	);

	// One press, one activation, and only from a press that started while the
	// action was available (the registry's activation gate). A mouse, touch or
	// pen press is judged at its click, which the browser sends on release even
	// to an `aria-disabled` button.
	function activate(event: MouseEvent) {
		if (actions.admitClick(event, id, enabled)) actions.run(id);
	}

	// Keys are judged at keydown, the only point where a native click can be
	// cancelled (Enter clicks on keydown, Space on release). A completion action
	// takes one fresh press that starts while it is enabled, so neither a held
	// key nor one pressed while busy confirms the next item. Other actions may
	// repeat, but not from a press that finds them unavailable.
	function keydown(event: KeyboardEvent) {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		const admitted = action.completion ? actions.admitNativeKey(event, enabled) : enabled;
		if (!admitted) event.preventDefault();
	}

	const own = $derived({
		type: 'button' as const,
		'data-action': id,
		class: cn(buttonVariants({ variant, size: iconOnly ? 'icon' : size }), 'relative', className),
		'aria-label': iconOnly ? action.label : undefined,
		'aria-disabled': !enabled,
		'aria-busy': busy || undefined,
		'aria-keyshortcuts':
			chords.map((chord) => ariaChord(chord, actions.apple)).join(' ') || undefined,
		'aria-describedby': describedby,
		onclick: activate,
		onpointerdown: (event: PointerEvent) => actions.pointerDown(event, id, enabled),
		onpointerup: (event: PointerEvent) => actions.pointerUp(event),
		onpointercancel: (event: PointerEvent) => actions.pointerCancel(event),
		onkeydown: keydown
	});
</script>

{#snippet content()}
	{@render icon?.()}
	{#if !iconOnly}
		<span>{action.label}</span>
		{#if showShortcut && chords[0]}<Kbd chord={chords[0]} apple={actions.apple} />{/if}
	{/if}
	{#if busy}
		<span class="absolute inset-x-0 bottom-0 h-0.5 bg-current" aria-hidden="true"></span>
	{/if}
{/snippet}

<!-- One button whether or not the label shows, so a label collapsing under a
     focused button keeps its focus. Only the icon-only form shows the tooltip. -->
<Tooltip text={tooltip} disabled={!iconOnly}>
	{#snippet children(props)}
		<button bind:this={ref} {...mergeProps(props, own, rest)}>{@render content()}</button>
	{/snippet}
</Tooltip>
{#if reason && !describedBy}<span class="sr-only" id="{uid}-reason">{reason}</span>{/if}
{#if chords.length}
	<span class="sr-only" id="{uid}-keys">
		{ui.shortcut(chords.map((chord) => spokenChord(chord, actions.apple)).join(' or '))}
	</span>
{/if}
