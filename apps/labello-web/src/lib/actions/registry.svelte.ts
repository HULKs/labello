import { getContext, setContext, untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import {
	actionIds,
	catalog,
	shortcutsFor,
	type ActionDefinition,
	type ActionId,
	type BindingOverrides
} from './catalog.js';
import { chordFromEvent, chordsEqual, isApplePlatform, type Chord } from './chords.js';

/** What a mounted screen offers for one catalogue action. */
export interface ActionHandler {
	run: () => void;
	/** Unavailable actions keep their place and shortcut but do nothing. */
	enabled?: () => boolean;
	/** Why the action is unavailable, shown beside it and in command search. */
	disabledReason?: () => string | undefined;
}

export interface AvailableAction {
	action: ActionDefinition;
	enabled: boolean;
	disabledReason: string | undefined;
	shortcuts: Chord[];
}

export type Suppression = 'overlay' | 'text' | 'native';

const textInputTypes = new Set([
	'text',
	'search',
	'email',
	'number',
	'password',
	'tel',
	'url',
	'date',
	'datetime-local',
	'month',
	'time',
	'week'
]);

function isTextEntry(element: Element): boolean {
	if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true;
	if (element instanceof HTMLInputElement) return textInputTypes.has(element.type);
	return element instanceof HTMLElement && element.isContentEditable;
}

const activatable =
	'button, a[href], summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"], [role="gridcell"]';
const composite =
	'[role="radiogroup"], [role="grid"], [role="tablist"], [role="listbox"], [role="menu"], [role="slider"], [role="tree"], select';
const navigationKeys = new Set([
	'ArrowLeft',
	'ArrowRight',
	'ArrowUp',
	'ArrowDown',
	'Home',
	'End',
	'PageUp',
	'PageDown'
]);
const overlayRoles = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/**
 * Why a shortcut must not reach the workspace from this event, if it must not
 * (inventory 15 §4). Text fields own their keys. Menus, dialogs and drawers
 * block workspace dispatch, except that a surface may accept named actions
 * through `data-shortcut-scope` (a drawer accepts its own toggle). Space and
 * Enter on a focused control activate that control, never a second command,
 * and arrow keys belong to the composite widget that has focus.
 */
export function shortcutSuppression(
	event: KeyboardEvent,
	action: ActionDefinition
): Suppression | undefined {
	const target = event.target instanceof Element ? event.target : null;
	const scope = target?.closest('[data-shortcut-scope]');
	const scopeAllows = scope
		? (scope.getAttribute('data-shortcut-scope') ?? '').split(/\s+/).includes(action.id)
		: undefined;
	if (scopeAllows === false) return 'overlay';
	if (scopeAllows === undefined) {
		if (target?.closest(overlayRoles)) return 'overlay';
		// Focus outside an open modal surface (it was lost to the body) still blocks.
		if (typeof document !== 'undefined' && document.querySelector('[aria-modal="true"]'))
			return 'overlay';
	}
	if (target && isTextEntry(target) && !action.allowInText) return 'text';
	const key = event.key;
	if (target && (key === ' ' || key === 'Enter') && target.closest(activatable)) return 'native';
	if (target && navigationKeys.has(key) && target.closest(composite)) return 'native';
	return undefined;
}

/**
 * Runtime availability for the catalogue. Screens register the actions they
 * offer while mounted; the shortcut dispatcher, the More menu and command
 * search all read the same registrations, so they cannot disagree.
 */
export class ActionRegistry {
	#handlers = new SvelteMap<ActionId, ActionHandler[]>();
	overrides = $state<BindingOverrides>({});
	readonly apple: boolean;
	/** Keys currently down, by physical code, to recognise held keys without `repeat`. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- keyboard bookkeeping, never rendered
	#held = new Set<string>();
	/** Completion keys that fired and wait for release before they can fire again. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- keyboard bookkeeping, never rendered
	#spent = new Set<string>();

	constructor(options: { overrides?: BindingOverrides; apple?: boolean } = {}) {
		this.overrides = options.overrides ?? {};
		this.apple = options.apple ?? isApplePlatform();
	}

	/**
	 * Offer `id` while the caller is mounted. Returns the matching withdrawal.
	 * Safe to call from an effect: it never subscribes the caller to the map.
	 */
	register(id: ActionId, handler: ActionHandler): () => void {
		untrack(() => this.#handlers.set(id, [...(this.#handlers.get(id) ?? []), handler]));
		return () =>
			untrack(() => {
				const remaining = (this.#handlers.get(id) ?? []).filter((entry) => entry !== handler);
				if (remaining.length) this.#handlers.set(id, remaining);
				else this.#handlers.delete(id);
			});
	}

	#handler(id: ActionId): ActionHandler | undefined {
		return this.#handlers.get(id)?.at(-1);
	}

	has(id: ActionId): boolean {
		return this.#handlers.has(id);
	}

	shortcuts(id: ActionId): Chord[] {
		return shortcutsFor(id, this.overrides);
	}

	describe(id: ActionId): AvailableAction | undefined {
		const handler = this.#handler(id);
		if (!handler) return undefined;
		const enabled = handler.enabled?.() ?? true;
		return {
			action: catalog[id],
			enabled,
			disabledReason: enabled ? undefined : handler.disabledReason?.(),
			shortcuts: this.shortcuts(id)
		};
	}

	/** Registered actions in catalogue order, for command search and menus. */
	available(): AvailableAction[] {
		return actionIds.flatMap((id) => this.describe(id) ?? []);
	}

	/** Run `id` if it is registered and enabled. Returns whether it ran. */
	run(id: ActionId): boolean {
		const handler = this.#handler(id);
		if (!handler || !(handler.enabled?.() ?? true)) return false;
		handler.run();
		return true;
	}

	#match(chord: Chord): ActionDefinition | undefined {
		for (const id of actionIds) {
			if (!this.#handlers.has(id)) continue;
			if (this.shortcuts(id).some((candidate) => chordsEqual(candidate, chord))) return catalog[id];
		}
		return undefined;
	}

	/** Window `keydown`. Returns whether the event was consumed. */
	handleKeydown(event: KeyboardEvent): boolean {
		const code = event.code || event.key;
		const wasHeld = this.#held.has(code);
		this.#held.add(code);
		if (event.defaultPrevented || event.isComposing) return false;
		const chord = chordFromEvent(event, this.apple);
		if (!chord) return false;
		const action = this.#match(chord);
		if (!action || shortcutSuppression(event, action)) return false;
		event.preventDefault();
		if (action.completion && (event.repeat || wasHeld || this.#spent.has(code))) return true;
		this.run(action.id);
		// Spent even when the action was unavailable: holding the key until it is
		// enabled again never confirms.
		if (action.completion) this.#spent.add(code);
		return true;
	}

	/**
	 * Keydown on a focused control that would activate a completion action
	 * natively (Enter clicks on every auto-repeat; Space clicks on release).
	 * The browser's activation never passes through `handleKeydown`, so the
	 * control asks here first and cancels the keydown when the press is not
	 * fresh: auto-repeat, a key still held from the previous decision, or one
	 * already spent. A press that starts while the control is unavailable
	 * (`enabled` false, for example busy) is spent too: Space activates on
	 * release, and a release after the action is enabled again must not count.
	 * Returns whether the activation may proceed.
	 */
	admitNativeActivation(event: KeyboardEvent, enabled: boolean): boolean {
		const code = event.code || event.key;
		if (event.repeat || this.#held.has(code) || this.#spent.has(code)) return false;
		this.#spent.add(code);
		return enabled;
	}

	/** Window `keyup`: a released key is fresh again. */
	handleKeyup(event: KeyboardEvent): void {
		const code = event.code || event.key;
		this.#held.delete(code);
		this.#spent.delete(code);
	}

	/** Window `blur`: keys released elsewhere never arrive, so forget them. */
	releaseAll(): void {
		this.#held.clear();
		this.#spent.clear();
	}
}

const registryKey = Symbol('labello-actions');

export function provideActions(registry: ActionRegistry): ActionRegistry {
	return setContext(registryKey, registry);
}

export function useActions(): ActionRegistry {
	const registry = getContext<ActionRegistry | undefined>(registryKey);
	if (!registry) throw new Error('The action registry is not provided');
	return registry;
}

/**
 * Register `id` for the lifetime of the calling component. Call during
 * component initialisation.
 */
export function offerAction(id: ActionId, handler: ActionHandler): ActionRegistry {
	const registry = useActions();
	$effect(() => registry.register(id, handler));
	return registry;
}
