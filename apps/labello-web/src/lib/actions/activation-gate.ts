/**
 * The activation contract for completion actions (Confirm & next and the other
 * decisions that advance to the next item):
 *
 * - Keyboard: Enter or Space activates on a fresh keydown only, through a
 *   focused button or a shortcut. Auto-repeat and a held key never do, and a
 *   key release never does (completion buttons cancel the browser's own key
 *   click).
 * - Pointer: a mouse, touch or pen click activates only for its own press, and
 *   only if that press began while the action was available.
 * - All clear: once a completion fires, the next one is admitted only after
 *   every key and pointer press that was down at any moment since has been
 *   released. A press that begins before then never activates. Held or
 *   overlapping presses therefore confirm at most one item; release
 *   everything and press again.
 * - Every path (button, shortcut, command search, menu, form submission,
 *   script or assistive technology) asks `activate` with the press it came
 *   from. One without a press needs only an available action and a clear gate.
 * - Lost releases: window blur or a hidden page forgets every press. On Apple
 *   platforms with Meta keyup suppression (macOS, iPadOS), Meta's release ends
 *   the keys pressed while Meta was held; other held keys stay down.
 *
 * Presses are tracked on their own: keys by physical code, pointers by
 * `pointerId`. Pure bookkeeping: the registry translates DOM events and says
 * which press, if any, an activation came from.
 */

/** A press: `key:<code>` or `pointer:<pointerId>`. */
export type PressId = `key:${string}` | `pointer:${number}`;

export const keyPress = (code: string): PressId => `key:${code}`;
export const pointerPress = (pointerId: number): PressId => `pointer:${pointerId}`;

interface Press {
	down: boolean;
	/** Keys: the latest keydown began this press, it is not auto-repeat or held. */
	fresh: boolean;
	/** Keys: Meta was held when the press began. */
	withMeta: boolean;
	/** The gate was clear when the press began. */
	clear: boolean;
	/** Completions fired before the press began. */
	fired: number;
	/** Completion actions available when the press began. */
	enabled: Set<string>;
	/** The press activated something or was cancelled; it never activates again. */
	spent: boolean;
}

export class ActivationGate {
	#presses = new Map<PressId, Press>();
	#fired = 0;
	#clear = true;

	/**
	 * A keydown, with whether Meta was held. Auto-repeat, or a key already
	 * down, continues its press.
	 */
	keyDown(code: string, repeat: boolean, enabled: Iterable<string>, meta = false): void {
		const press = this.#presses.get(keyPress(code));
		if (press?.down) press.fresh = false;
		else this.#begin(keyPress(code), enabled, !repeat, meta);
	}

	keyUp(code: string): void {
		this.#end(keyPress(code));
	}

	/**
	 * Meta was released on an Apple platform with Meta keyup suppression
	 * (macOS, iPadOS), which sends no keyup for a key pressed while Meta was
	 * held. End exactly those presses; other held keys stay down.
	 */
	metaReleased(): void {
		for (const [id, press] of this.#presses)
			if (id.startsWith('key:') && press.withMeta) press.down = false;
		this.#settle();
	}

	pointerDown(pointerId: number, enabled: Iterable<string>): void {
		this.#begin(pointerPress(pointerId), enabled, true, false);
	}

	pointerUp(pointerId: number): void {
		this.#end(pointerPress(pointerId));
	}

	/** The browser took the pointer over (scroll, gesture): its press never activates. */
	pointerCancel(pointerId: number): void {
		const press = this.#presses.get(pointerPress(pointerId));
		if (press) press.spent = true;
		this.#end(pointerPress(pointerId));
	}

	/** The control the press began on showed `action` as unavailable (for example busy). */
	unavailableAtStart(id: PressId, action: string): void {
		this.#presses.get(id)?.enabled.delete(action);
	}

	/**
	 * Whether completion `action`, `enabled` now, activates for the press `from`
	 * (undefined: no press, such as a script or assistive technology). Records
	 * the firing when it does.
	 */
	activate(action: string, from: PressId | undefined, enabled: boolean): boolean {
		if (!this.admits(action, from, enabled)) return false;
		const press = from && this.#presses.get(from);
		if (press) press.spent = true;
		this.#fired += 1;
		this.#clear = !this.#anyDown();
		return true;
	}

	/** Whether `activate` would admit this, without recording anything. */
	admits(action: string, from: PressId | undefined, enabled: boolean): boolean {
		if (!enabled || !this.#clear) return false;
		if (!from) return true;
		const press = this.#presses.get(from);
		if (!press || press.spent || !press.clear || press.fired !== this.#fired) return false;
		if (!press.enabled.has(action)) return false;
		// Keys act on their fresh keydown; pointers on the click after release.
		return from.startsWith('key:') ? press.down && press.fresh : !press.down;
	}

	/**
	 * Focus left the window or the page was hidden: releases may never arrive.
	 * Forget every press; the gate is clear and held keys are fresh again.
	 */
	releaseAll(): void {
		this.#presses.clear();
		this.#clear = true;
	}

	#begin(id: PressId, enabled: Iterable<string>, fresh: boolean, withMeta: boolean): void {
		// A released press is kept only for the click that follows its release;
		// once another press begins, that click has had its turn.
		for (const [other, press] of this.#presses) if (!press.down) this.#presses.delete(other);
		this.#presses.set(id, {
			down: true,
			fresh,
			withMeta,
			clear: this.#clear,
			fired: this.#fired,
			enabled: new Set(enabled),
			spent: false
		});
	}

	#end(id: PressId): void {
		const press = this.#presses.get(id);
		if (press) press.down = false;
		this.#settle();
	}

	#settle(): void {
		if (!this.#anyDown()) this.#clear = true;
	}

	#anyDown(): boolean {
		for (const press of this.#presses.values()) if (press.down) return true;
		return false;
	}
}
