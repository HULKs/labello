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
		label,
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
		/**
		 * The visible name where context qualifies the catalogue's (Check now
		 * for Check again). Menus and command search keep the catalogue name.
		 */
		label?: string;
		/** A submission is in flight: keep the label, show the progress underline. */
		busy?: boolean;
		showShortcut?: boolean;
		/** IDs of visible text that explains the button, read before the shortcut. */
		describedBy?: string;
		class?: string;
		ref?: HTMLButtonElement | null;
		[key: `data-${string}`]: unknown;
		/** For toggles and disclosure buttons. */
		'aria-pressed'?: boolean;
		'aria-expanded'?: boolean;
		'aria-controls'?: string;
	} = $props();

	const actions = useActions();
	const action = $derived(catalog[id]);
	const name = $derived(label ?? action.label);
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
	const tooltip = $derived(chords[0] ? `${name} (${formatChord(chords[0], actions.apple)})` : name);

	// Every activation goes through the registry, which applies the activation
	// gate to completion actions: a pointer click counts only for a press that
	// began while the action was available and the gate was clear.
	function activate() {
		actions.activate(id, { enabled });
	}

	// A completion button acts on a fresh Enter or Space keydown and cancels
	// the browser's own key click, so a key release never activates it. Other
	// buttons keep native activation, except from a press that finds them
	// unavailable.
	function keydown(event: KeyboardEvent) {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		if (action.completion) actions.activateFromKey(event, id, enabled);
		else if (!enabled) event.preventDefault();
	}

	function keyup(event: KeyboardEvent) {
		if (action.completion && event.key === ' ') event.preventDefault();
	}

	const own = $derived({
		type: 'button' as const,
		'data-action': id,
		class: cn(buttonVariants({ variant, size: iconOnly ? 'icon' : size }), 'relative', className),
		'aria-label': iconOnly ? name : undefined,
		'aria-disabled': !enabled,
		'aria-busy': busy || undefined,
		'aria-keyshortcuts':
			chords.map((chord) => ariaChord(chord, actions.apple)).join(' ') || undefined,
		'aria-describedby': describedby,
		onclick: activate,
		onpointerdown: (event: PointerEvent) => actions.pointerDownOn(event, id, enabled),
		onkeydown: keydown,
		onkeyup: keyup
	});
</script>

{#snippet content()}
	{@render icon?.()}
	{#if !iconOnly}
		<span>{name}</span>
		{#if showShortcut && chords[0]}<Kbd chord={chords[0]} apple={actions.apple} />{/if}
	{/if}
	{#if busy}
		<span class="absolute inset-x-0 bottom-0 h-0.5 bg-current" aria-hidden="true"></span>
	{/if}
{/snippet}

<!-- One button whether or not the label shows, so a label collapsing under a
     focused button keeps its focus. Only the icon-only form shows the tooltip. -->
<Tooltip text={reason ?? tooltip} disabled={!iconOnly}>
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
