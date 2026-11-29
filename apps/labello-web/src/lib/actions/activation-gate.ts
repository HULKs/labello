/**
 * Which presses may activate an action: one press, one activation, and only
 * when the action was available as the press started and is still available
 * when it activates.
 *
 * Every outstanding press is tracked on its own, each key by physical code
 * and each pointer (mouse, touch, pen) by `pointerId`, so interleaved presses
 * cannot clear or reuse each other's state. A press that starts while the
 * action is unavailable is spent: holding it until the action is available
 * again, or releasing it then, never activates.
 *
 * Keys are decided at keydown, because a cancelled keydown is the only way to
 * stop a focused button's native click (Enter clicks on keydown, Space on
 * release). Pointer presses are decided at their click, which the browser
 * dispatches on release whatever `aria-disabled` says. Clicks without a
 * pointer (keyboard activation admitted at keydown, assistive technology,
 * `element.click()`) only need the action to be available.
 *
 * Pure bookkeeping: the registry translates DOM events into these calls.
 */

/** Where a click came from, as far as the click event can tell. */
export type ClickSource =
	/** A pointer click with its `pointerId`, or undefined when the event has none. */
	| { kind: 'pointer'; pointerId: number | undefined }
	/** Keyboard activation, assistive technology or a script. */
	| { kind: 'other' };

interface KeyPress {
	/** The latest keydown for this code started the press (not auto-repeat or held). */
	fresh: boolean;
	/** The press was offered to an action; later keydowns of it never activate. */
	spent: boolean;
}

interface PointerPress {
	/** The action whose control the press started on. */
	action: string;
	/** The action was available when the press started. */
	startedEnabled: boolean;
	released: boolean;
}

export class ActivationGate {
	#keys = new Map<string, KeyPress>();
	#pointers = new Map<number, PointerPress>();
	/** The pointer released most recently, for clicks that do not name theirs. */
	#lastReleased: number | undefined;

	/** A keydown for `code`. Auto-repeat, or a key already down, continues its press. */
	keyDown(code: string, repeat: boolean): void {
		const press = this.#keys.get(code);
		if (press) press.fresh = false;
		else this.#keys.set(code, { fresh: !repeat, spent: false });
	}

	/** A keyup for `code`: the next keydown starts a new press. */
	keyUp(code: string): void {
		this.#keys.delete(code);
	}

	/**
	 * The current keydown of `code` offers to activate a completion action that
	 * is `enabled` now. Admits only the first keydown of a fresh press, and only
	 * when the action is enabled; the press is spent either way.
	 */
	admitKey(code: string, enabled: boolean): boolean {
		const press = this.#keys.get(code) ?? { fresh: true, spent: false };
		this.#keys.set(code, press);
		if (!press.fresh || press.spent) return false;
		press.spent = true;
		return enabled;
	}

	/** A pointer press starts on the control of `action`, which is `enabled` now. */
	pointerDown(pointerId: number, action: string, enabled: boolean): void {
		this.#pointers.set(pointerId, { action, startedEnabled: enabled, released: false });
	}

	/** A pointer is released anywhere. Its click, if any, follows. */
	pointerUp(pointerId: number): void {
		const press = this.#pointers.get(pointerId);
		if (press) press.released = true;
		this.#lastReleased = pointerId;
	}

	/** The browser took the pointer over (scroll, gesture): no click belongs to it. */
	pointerCancel(pointerId: number): void {
		this.#pointers.delete(pointerId);
	}

	/**
	 * A click on the control of `action`, which is `enabled` now. Returns
	 * whether it activates. A pointer click consumes its press and counts only
	 * if that press started on this action while it was enabled.
	 */
	click(action: string, source: ClickSource, enabled: boolean): boolean {
		if (source.kind === 'other') return enabled;
		const pointerId = source.pointerId ?? this.#lastReleased;
		if (pointerId === undefined) return false;
		const press = this.#pointers.get(pointerId);
		this.#pointers.delete(pointerId);
		if (!press || press.action !== action || !press.released) return false;
		return press.startedEnabled && enabled;
	}

	/**
	 * Focus left the window or the page was hidden: releases may never arrive.
	 * Keys are fresh again; interrupted pointer presses never activate.
	 */
	releaseAll(): void {
		this.#keys.clear();
		this.#pointers.clear();
		this.#lastReleased = undefined;
	}
}
