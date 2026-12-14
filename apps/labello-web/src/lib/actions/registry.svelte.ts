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
import { ActivationGate, keyPress, pointerPress, type PressId } from './activation-gate.js';
import {
	chordFromEvent,
	chordFromMouse,
	chordsEqual,
	isApplePlatform,
	suppressesMetaKeyup,
	type Chord
} from './chords.js';

export interface ActivationOptions {
	/** The control's own availability, when it knows more (busy). */
	enabled?: boolean;
	/** The press it came from, captured with `currentPress()`; null for none. */
	from?: PressId | null;
}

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
	'button, input, a[href], summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"], [role="gridcell"]';
const composite =
	'input[type="radio"], input[type="range"], [role="radiogroup"], [role="grid"], [role="tablist"], [role="listbox"], [role="menu"], [role="slider"], [role="tree"], select';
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
const menuOrDialog = '[role="dialog"], [role="alertdialog"], [role="menu"]';
const overlayRoles = `${menuOrDialog}, [role="listbox"]`;
const openModal = '[aria-modal="true"]:not([data-state="closed"])';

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
		// The inline object list can delete its selection. Arrowing to a different
		// option only focuses it, and drawers still own their shortcut scope.
		const selection =
			action.id === 'deleteObject' &&
			target?.matches('[role="option"][aria-selected="true"][data-object-id]');
		if (target?.closest(selection ? menuOrDialog : overlayRoles)) return 'overlay';
		// Focus outside an open modal surface (it was lost to the body) still blocks.
		if (typeof document !== 'undefined' && document.querySelector(openModal)) return 'overlay';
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
	/** The account's modifier for dragging the image. */
	panModifier = $state<'Control' | 'Alt' | 'Shift' | 'Meta'>('Control');
	readonly apple: boolean;
	/** Meta's release ends the keys pressed with it (`suppressesMetaKeyup`). */
	readonly metaKeyupSuppressed: boolean;
	/** Which key and pointer presses may still activate a completion. Never rendered. */
	#gate = new ActivationGate();
	/** The last input event the gate has seen, so each one counts once. */
	#observed: Event | undefined;
	/** The press whose input event is being handled now, if any. */
	#current: PressId | undefined;
	/** The pointer released most recently, for clicks that do not name theirs. */
	#lastPointer: number | undefined;

	constructor(
		options: { overrides?: BindingOverrides; apple?: boolean; metaKeyupSuppressed?: boolean } = {}
	) {
		this.overrides = options.overrides ?? {};
		this.apple = options.apple ?? isApplePlatform();
		this.metaKeyupSuppressed =
			options.metaKeyupSuppressed ?? options.apple ?? suppressesMetaKeyup();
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

	/**
	 * The one way to activate `id`, from a button, shortcut, menu, command
	 * search or script. Returns whether it ran. An action runs only when it is
	 * registered and enabled (`enabled`, when the control knows more, such as
	 * busy). A completion action also has to pass the activation gate, for the
	 * press whose input is being handled now, or `from` when the caller
	 * captured it earlier with `currentPress()`.
	 */
	activate(id: ActionId, options: ActivationOptions = {}): boolean {
		const handler = this.#handler(id);
		if (!handler || !this.#enabled(id, options)) return false;
		if (catalog[id].completion && !this.#gate.activate(id, this.#from(options), true)) return false;
		handler.run();
		return true;
	}

	/** Whether `activate` would run `id` now, without running it. */
	wouldActivate(id: ActionId, options: ActivationOptions = {}): boolean {
		if (!this.#enabled(id, options)) return false;
		return !catalog[id].completion || this.#gate.admits(id, this.#from(options), true);
	}

	#enabled(id: ActionId, options: ActivationOptions): boolean {
		const handler = this.#handler(id);
		return !!handler && (handler.enabled?.() ?? true) && options.enabled !== false;
	}

	#from(options: ActivationOptions): PressId | undefined {
		return options.from === undefined ? this.#current : (options.from ?? undefined);
	}

	/**
	 * The press whose input is being handled now, for a caller that activates
	 * later in the same interaction (command search closes its dialog first).
	 */
	currentPress(): PressId | null {
		return this.#current ?? null;
	}

	#completionsEnabled(): ActionId[] {
		return actionIds.filter((id) => {
			const handler = this.#handler(id);
			return catalog[id].completion && !!handler && (handler.enabled?.() ?? true);
		});
	}

	/**
	 * Mark `press` as the input being handled. It stays current for the rest of
	 * this task, so a click a widget synthesises from it (a menu's pointerup or
	 * Enter) is still attributed to it.
	 */
	#handling(press: PressId | undefined): void {
		this.#current = press;
		setTimeout(() => {
			if (this.#current === press) this.#current = undefined;
		});
	}

	/**
	 * The action a chord activates. Several registered actions may share a
	 * chord (Space for each primary decision); the enabled one wins, then
	 * catalogue order, so a disabled sibling never swallows the key.
	 */
	#match(chord: Chord): ActionDefinition | undefined {
		let first: ActionDefinition | undefined;
		for (const id of actionIds) {
			if (!this.#handlers.has(id)) continue;
			if (!this.shortcuts(id).some((candidate) => chordsEqual(candidate, chord))) continue;
			if (this.#enabled(id, {})) return catalog[id];
			first ??= catalog[id];
		}
		return first;
	}

	/**
	 * Window capture-phase `keydown`, before any control sees it. Records the
	 * press with the gate once, whichever listener sees the event first.
	 */
	observeKeydown(event: KeyboardEvent): void {
		if (this.#observed === event) return;
		this.#observed = event;
		this.#gate.keyDown(
			keyCode(event),
			event.repeat,
			this.#completionsEnabled(),
			event.metaKey && event.key !== 'Meta'
		);
		this.#handling(keyPress(keyCode(event)));
	}

	/** Window `keydown`. Returns whether the event was consumed. */
	handleKeydown(event: KeyboardEvent): boolean {
		this.observeKeydown(event);
		if (event.defaultPrevented || event.isComposing) return false;
		const chord = chordFromEvent(event, this.apple);
		if (!chord) return false;
		const action = this.#match(chord);
		if (!action || shortcutSuppression(event, action)) return false;
		event.preventDefault();
		// An edit can expose another selection before a held shortcut is released.
		if (!event.repeat || action.id !== 'deleteObject') this.activate(action.id);
		return true;
	}

	/**
	 * Enter or Space on a focused completion button. The browser's own key
	 * click is always cancelled, so a release never activates; the keydown
	 * itself activates when the gate admits it. `enabled` is the control's view.
	 */
	activateFromKey(event: KeyboardEvent, id: ActionId, enabled: boolean): void {
		this.observeKeydown(event);
		event.preventDefault();
		this.activate(id, { enabled });
	}

	/** Window `keyup`. */
	handleKeyup(event: KeyboardEvent): void {
		this.#gate.keyUp(keyCode(event));
		// macOS and iPadOS send no keyup for keys pressed while Meta was held.
		if (this.metaKeyupSuppressed && event.key === 'Meta') this.#gate.metaReleased();
		this.#handling(keyPress(keyCode(event)));
	}

	/** Window capture-phase `pointerdown`. */
	handlePointerdown(event: PointerEvent): void {
		if (this.#observed === event) return;
		this.#observed = event;
		this.#gate.pointerDown(event.pointerId, this.#completionsEnabled());
		this.#handling(pointerPress(event.pointerId));
	}

	/**
	 * `pointerdown` on the control of `id`: the control knows it is unavailable
	 * (busy) although the action is registered as enabled.
	 */
	pointerDownOn(event: PointerEvent, id: ActionId, enabled: boolean): void {
		this.handlePointerdown(event);
		if (!enabled) this.#gate.unavailableAtStart(pointerPress(event.pointerId), id);
	}

	/** Window capture-phase `pointerup`. */
	handlePointerup(event: PointerEvent): void {
		this.#gate.pointerUp(event.pointerId);
		this.#lastPointer = event.pointerId;
		this.#handling(pointerPress(event.pointerId));
	}

	/**
	 * Window `mouseup` of a secondary button, for shortcuts saved to one. The
	 * browser's own Back and Forward on the side buttons happen here too.
	 */
	handleMouseup(event: MouseEvent): boolean {
		const chord = chordFromMouse(event, this.apple);
		const action = chord && !event.defaultPrevented ? this.#match(chord) : undefined;
		if (!action) return false;
		const target = event.target instanceof Element ? event.target : null;
		if (target?.closest(overlayRoles) || (target && isTextEntry(target))) return false;
		if (document.querySelector(openModal)) return false;
		event.preventDefault();
		this.activate(action.id);
		return true;
	}

	/** Window capture-phase `pointercancel`. */
	handlePointercancel(event: PointerEvent): void {
		this.#gate.pointerCancel(event.pointerId);
	}

	/**
	 * Window capture-phase `click`. Chromium sends a pointer's click as a
	 * `PointerEvent` naming it; keyboard and scripted clicks have `pointerId`
	 * -1 and no `pointerType`, and keep the press already being handled (a
	 * widget's synthesised click) or none. A plain `MouseEvent` with a click
	 * count, as older engines send, belongs to the pointer released last.
	 */
	handleClick(event: MouseEvent): void {
		if (typeof PointerEvent !== 'undefined' && event instanceof PointerEvent && event.pointerType)
			this.#handling(pointerPress(event.pointerId));
		else if (event.detail > 0 && this.#lastPointer !== undefined)
			this.#handling(pointerPress(this.#lastPointer));
	}

	/** Window `blur` or a hidden page: releases may never arrive, so forget presses. */
	releaseAll(): void {
		this.#gate.releaseAll();
		this.#observed = undefined;
		this.#current = undefined;
	}
}

function keyCode(event: KeyboardEvent): string {
	return event.code || event.key;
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
