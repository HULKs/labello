/**
 * Grouped, bounded undo over immutable snapshots (CNV-16, decision 04).
 * Edits with the same group key within the window merge into one step, so a
 * run of arrow presses undoes at once. A new edit clears redo. The stacks
 * keep at most `limit` steps and drop the oldest.
 */
export const undoGroupWindowMs = 600;
export const undoLimit = 256;

interface Step<T> {
	before: T;
	group: string | undefined;
	at: number;
}

export class EditHistory<T> {
	#undo: Step<T>[] = [];
	#redo: T[] = [];
	readonly #limit: number;
	readonly #window: number;

	constructor(options: { limit?: number; windowMs?: number } = {}) {
		this.#limit = options.limit ?? undoLimit;
		this.#window = options.windowMs ?? undoGroupWindowMs;
	}

	get canUndo(): boolean {
		return this.#undo.length > 0;
	}

	get canRedo(): boolean {
		return this.#redo.length > 0;
	}

	get depth(): number {
		return this.#undo.length;
	}

	/**
	 * Record that the state was `before` until now. With a `group` matching the
	 * previous step inside the window, the step absorbs this one.
	 */
	record(before: T, group?: string, now = Date.now()): void {
		this.#redo = [];
		const last = this.#undo.at(-1);
		if (group !== undefined && last && last.group === group && now - last.at <= this.#window) {
			last.at = now;
			return;
		}
		this.#undo.push({ before, group, at: now });
		if (this.#undo.length > this.#limit) this.#undo.shift();
	}

	/** Returns the state to restore, given the current one, or undefined. */
	undo(current: T): T | undefined {
		const step = this.#undo.pop();
		if (!step) return undefined;
		this.#redo.push(current);
		if (this.#redo.length > this.#limit) this.#redo.shift();
		return step.before;
	}

	redo(current: T): T | undefined {
		const next = this.#redo.pop();
		if (next === undefined) return undefined;
		this.#undo.push({ before: current, group: undefined, at: 0 });
		if (this.#undo.length > this.#limit) this.#undo.shift();
		return next;
	}

	/** Close the open group, so the next edit starts a new step. */
	seal(): void {
		const last = this.#undo.at(-1);
		if (last) last.group = undefined;
	}

	clear(): void {
		this.#undo = [];
		this.#redo = [];
	}
}
